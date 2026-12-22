import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from '../App'
import type { Database } from '../db/interface'
import { createExpense, getCategoriesByRoute, getPanelsByRoute } from '../db/queries'
import { createReceipt, getReceipt } from '../db/receipts'
import { getTestDb, renderWithProviders, setupTestDb } from '../test-utils'

const ID = '11111111-1111-4111-8111-111111111111'

function watchPanelLog(db: Database): boolean[] {
  const { execute, transaction } = db
  const queuedInTransaction: boolean[] = []
  let open = false
  db.transaction = async (fn) => {
    await transaction(async (tx) => {
      open = true
      try {
        await fn(tx)
      } finally {
        open = false
      }
    })
  }
  db.execute = (sql, params) => {
    if (sql.startsWith('INSERT INTO sync_log') && params?.[2] === 'panels') {
      queuedInTransaction.push(open)
    }
    return execute(sql, params)
  }
  return queuedInTransaction
}

beforeEach(async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false }))
  await setupTestDb()
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('deleting a panel from its page', () => {
  it.each([
    ['removes receipts with the expenses', 'Delete panel and all expenses', true],
    ['keeps receipts of moved expenses', 'Delete panel only (move expenses to default)', false],
  ])('%s', async (_name, button, removed) => {
    // #given
    const { db, state } = getTestDb()
    const [, panel] = await getPanelsByRoute(db, state.personalRouteId)
    const [category] = await getCategoriesByRoute(db, state.personalRouteId)
    const expense = await createExpense(db, {
      panelId: panel.id,
      categoryId: category.id,
      amount: 1500,
      currency: 'USD',
      date: '2026-01-15',
    })
    await createReceipt(db, state.userId, {
      id: ID,
      expenseKey: expense.id,
      contentType: 'image/jpeg',
      byteSize: 100,
    })
    const queuedInTransaction = watchPanelLog(db)
    renderWithProviders(<App />, `/personal/panel/${panel.id}`)
    fireEvent.click(await screen.findByRole('button', { name: 'Panel actions' }))
    fireEvent.click(screen.getByRole('button', { name: 'Delete panel' }))

    // #when
    fireEvent.click(await screen.findByText(button))

    // #then
    await waitFor(async () => {
      expect(await db.query('SELECT id FROM panels WHERE id = ?', [panel.id])).toEqual([])
    })
    expect((await getReceipt(db, ID))?.deleted_at !== null).toBe(removed)
    expect(queuedInTransaction).toEqual([true])
    const [expenseAfter] = await db.query<{ panel_id: string }>('SELECT panel_id FROM expenses')
    const [logged] = await db.query<{ payload: string }>(
      "SELECT payload FROM sync_log WHERE table_name = 'panels' AND action = 'delete'",
    )
    expect(JSON.parse(logged.payload)).toMatchObject({
      id: panel.id,
      reassignToPanelId: removed ? null : expenseAfter.panel_id,
    })
  })
})
