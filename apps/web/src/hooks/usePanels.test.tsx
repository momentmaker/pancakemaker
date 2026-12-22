import { renderHook, act } from '@testing-library/react'
import { describe, it, expect, beforeEach } from 'vitest'
import type { ReactNode } from 'react'
import { DatabaseProvider } from '../db/DatabaseContext.js'
import { AppStateContext } from './useAppState.js'
import { SyncProvider } from '../sync/SyncContext.js'
import { createExpense, getCategoriesByRoute, getPanelsByRoute } from '../db/queries.js'
import { createReceipt, getReceipt } from '../db/receipts.js'
import { getTestDb, setupTestDb } from '../test-utils.js'
import { usePanels } from './usePanels.js'

const ID = '11111111-1111-4111-8111-111111111111'

function wrapper({ children }: { children: ReactNode }) {
  const { db, state } = getTestDb()
  return (
    <DatabaseProvider database={db}>
      <AppStateContext.Provider value={state}>
        <SyncProvider>{children}</SyncProvider>
      </AppStateContext.Provider>
    </DatabaseProvider>
  )
}

beforeEach(async () => {
  await setupTestDb()
})

describe('usePanels', () => {
  it.each([
    ['removes receipts when a panel is deleted with its expenses', false, true],
    ['keeps receipts when a panel’s expenses are moved', true, false],
  ])('%s', async (_name, reassign, removed) => {
    // #given
    const { db, state } = getTestDb()
    const [panel, other] = await getPanelsByRoute(db, state.personalRouteId)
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
    const { result } = renderHook(() => usePanels(state.personalRouteId), { wrapper })

    // #when
    await act(async () => {
      await result.current.remove(panel.id, reassign ? other.id : undefined)
    })

    // #then
    expect((await getReceipt(db, ID))?.deleted_at !== null).toBe(removed)
  })

  it('keeps the panel when its delete cannot be queued for sync', async () => {
    // #given
    const { db, state } = getTestDb()
    const [panel] = await getPanelsByRoute(db, state.personalRouteId)
    await db.execute(
      "CREATE TRIGGER no_log BEFORE INSERT ON sync_log WHEN NEW.table_name = 'panels' BEGIN SELECT RAISE(ABORT, 'log failed'); END",
    )
    const { result } = renderHook(() => usePanels(state.personalRouteId), { wrapper })

    // #when
    await act(async () => {
      await expect(result.current.remove(panel.id)).rejects.toThrow('log failed')
    })

    // #then
    expect(await db.query('SELECT id FROM panels WHERE id = ?', [panel.id])).toHaveLength(1)
  })
})
