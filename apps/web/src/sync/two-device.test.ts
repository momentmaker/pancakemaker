import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createTestDatabase } from '@pancakemaker/ledger/test-db'
import { runMigrations } from '@pancakemaker/ledger/migrations'
import { seedDefaultData } from '@pancakemaker/ledger/seed'
import { createCategory, createExpense } from '@pancakemaker/ledger/queries'
import { saveNewExpense } from '@pancakemaker/ledger/save-expense'
import { getEditableExpense } from '@pancakemaker/ledger/expense-actions'
import { saveExpenseReview } from '@pancakemaker/ledger/expense-reviews'
import { createReceipt, getExpenseReceipts } from '@pancakemaker/ledger/receipts'
import { expenseOccurrenceKey } from '@pancakemaker/ledger/expense-key'
import type { Database } from '@pancakemaker/ledger/interface'
import { reconcileAfterAuth } from './reconcile.js'
import { createSyncEngine } from './sync-engine.js'
import { installFakeSyncServer } from './test-sync-server.js'
import {
  getStoredSyncCursor,
  storeSyncCursor,
  clearSyncCursor,
  cursorAfter,
  storeToken,
  markHistorySynced,
} from './api-client.js'

const SERVER_USER = { id: 'server-user-id', email: 'real@email.com', baseCurrency: 'USD' }

beforeEach(() => {
  localStorage.clear()
  storeToken('test-token')
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
})

afterEach(() => {
  vi.restoreAllMocks()
})

async function createDevice(): Promise<Database> {
  const device = createTestDatabase()
  await runMigrations(device)
  await seedDefaultData(device, 'local@pancakemaker.app', 'USD')
  return device
}

async function syncOnce(device: Database): Promise<void> {
  const engine = createSyncEngine(device)
  await engine.sync(true)
  engine.stop()
}

async function idsIn(device: Database, table: string): Promise<string[]> {
  const rows = await device.query<{ id: string }>(`SELECT id FROM ${table} ORDER BY id`)
  return rows.map((r) => r.id)
}

async function snapshot(device: Database): Promise<Record<string, string[]>> {
  return {
    routes: await idsIn(device, 'routes'),
    categories: await idsIn(device, 'categories'),
    panels: await idsIn(device, 'panels'),
    expenses: await idsIn(device, 'expenses'),
  }
}

async function twoDevicesAfterMerge(): Promise<{
  deviceA: Record<string, string[]>
  deviceB: Record<string, string[]>
}> {
  installFakeSyncServer()
  const deviceA = await createDevice()
  await reconcileAfterAuth(deviceA, SERVER_USER)
  await syncOnce(deviceA)
  const cursorA = getStoredSyncCursor()
  clearSyncCursor()

  const deviceB = await createDevice()
  const personal = await deviceB.query<{ id: string }>(
    "SELECT id FROM routes WHERE type = 'personal'",
  )
  const coffee = await createCategory(deviceB, personal[0].id, 'Coffee', '#6b4f3a', 99)
  const daily = await deviceB.query<{ id: string }>(
    "SELECT id FROM panels WHERE route_id = ? AND name = 'Daily'",
    [personal[0].id],
  )
  await createExpense(deviceB, {
    panelId: daily[0].id,
    categoryId: coffee.id,
    amount: 300,
    currency: 'USD',
    date: '2026-01-05',
  })

  await reconcileAfterAuth(deviceB, SERVER_USER)
  await syncOnce(deviceB)
  storeSyncCursor(cursorA!)
  await syncOnce(deviceA)

  return { deviceA: await snapshot(deviceA), deviceB: await snapshot(deviceB) }
}

describe('two devices on one account', () => {
  it('end with the same routes, categories, panels and expenses after the second device merges', async () => {
    // #given / #when
    const { deviceA, deviceB } = await twoDevicesAfterMerge()

    // #then
    expect(deviceA).toEqual(deviceB)
  })

  it('end with one route of each type after the second device merges', async () => {
    // #given / #when
    const { deviceA } = await twoDevicesAfterMerge()

    // #then
    expect(deviceA.routes).toHaveLength(2)
  })

  it('catches up review history on upgrade while leaving the existing ledger cursor in place', async () => {
    const server = installFakeSyncServer({ pushTimestamp: '2026-01-06T00:00:00.000Z' })
    const deviceA = await createDevice()
    await reconcileAfterAuth(deviceA, SERVER_USER)
    const [panel] = await deviceA.query<{ id: string; route_id: string }>(
      'SELECT id, route_id FROM panels WHERE is_default = 1',
    )
    const [category] = await deviceA.query<{ id: string }>(
      'SELECT id FROM categories WHERE route_id = ?',
      [panel.route_id],
    )
    const expense = await saveNewExpense(deviceA, SERVER_USER.id, {
      panelId: panel.id,
      categoryId: category.id,
      amount: 2400,
      currency: 'USD',
      date: '2026-01-05',
    })
    await syncOnce(deviceA)

    clearSyncCursor()
    const deviceB = await createDevice()
    await reconcileAfterAuth(deviceB, SERVER_USER)
    await syncOnce(deviceB)

    await saveExpenseReview(deviceA, SERVER_USER.id, expense, {
      buy_again: 'maybe',
      planned_uses: 8,
    })
    await syncOnce(deviceA)
    const skippedReviewCursor = cursorAfter(server.entries.at(-1)!)
    await saveExpenseReview(deviceA, SERVER_USER.id, expense, { actual_uses: 3 })
    await syncOnce(deviceA)

    // Simulate the older build keeping its position after skipping the first review entry.
    clearSyncCursor()
    storeSyncCursor(skippedReviewCursor)
    await syncOnce(deviceB)

    expect(await getEditableExpense(deviceB, SERVER_USER.id, expense.id)).toMatchObject({
      buy_again: 'maybe',
      planned_uses: 8,
      actual_uses: 3,
    })
    expect(server.historyPulls.filter((t) => t === 'expense_reviews')).toHaveLength(1)
    expect(server.pullCursors.at(-1)).toBe(skippedReviewCursor)
    await syncOnce(deviceB)
    expect(server.historyPulls.filter((t) => t === 'expense_reviews')).toHaveLength(1)
  })
})

describe('receipts on two devices', () => {
  const RECEIPT = {
    id: '11111111-1111-4111-8111-111111111111',
    contentType: 'image/jpeg' as const,
    byteSize: 100,
  }

  async function connectedDevice(): Promise<Database> {
    clearSyncCursor()
    const device = await createDevice()
    await reconcileAfterAuth(device, SERVER_USER)
    await syncOnce(device)
    return device
  }

  it('shows a receipt on a recurring charge whose ID differs between devices', async () => {
    // #given
    installFakeSyncServer()
    const deviceA = await connectedDevice()
    const cursorA = getStoredSyncCursor()!
    const [panel] = await deviceA.query<{ id: string; route_id: string }>(
      'SELECT id, route_id FROM panels WHERE is_default = 1',
    )
    const [category] = await deviceA.query<{ id: string }>(
      'SELECT id FROM categories WHERE route_id = ?',
      [panel.route_id],
    )
    const series = await saveNewExpense(deviceA, SERVER_USER.id, {
      panelId: panel.id,
      categoryId: category.id,
      amount: 900,
      currency: 'USD',
      date: '2026-01-05',
      isRecurring: true,
      recurrenceType: 'monthly',
      recurrenceDay: 5,
    })
    const copy = `INSERT INTO expenses (id, panel_id, category_id, amount, currency, date, source_expense_id, created_at, updated_at)
                  VALUES (?, ?, ?, 900, 'USD', '2026-02-05', ?, '2026-02-05', '2026-02-05')`
    await deviceA.execute(copy, ['copy-on-a', panel.id, category.id, series.id])
    const key = `${series.id}:2026-02-05`
    await createReceipt(deviceA, SERVER_USER.id, { ...RECEIPT, expenseKey: key })
    storeSyncCursor(cursorA)
    await syncOnce(deviceA)

    // #when
    const deviceB = await connectedDevice()
    await deviceB.execute(copy, ['copy-on-b', panel.id, category.id, series.id])

    // #then
    const onB = await getEditableExpense(deviceB, SERVER_USER.id, 'copy-on-b')
    expect(await getExpenseReceipts(deviceB, expenseOccurrenceKey(onB!))).toHaveLength(1)
  })

  it('recovers receipts that an older version skipped', async () => {
    // #given
    const server = installFakeSyncServer()
    const deviceA = await connectedDevice()
    await createReceipt(deviceA, SERVER_USER.id, { ...RECEIPT, expenseKey: null })
    await syncOnce(deviceA)
    const cursor = getStoredSyncCursor()!
    const deviceB = await connectedDevice()
    await deviceB.execute('DELETE FROM receipts')
    clearSyncCursor()
    storeSyncCursor(cursor)
    markHistorySynced('expense_reviews', SERVER_USER.id)

    // #when
    await syncOnce(deviceB)
    await syncOnce(deviceB)

    // #then
    expect(await idsIn(deviceB, 'receipts')).toEqual([RECEIPT.id])
    expect(server.historyPulls.filter((table) => table === 'receipts')).toHaveLength(1)
  })
})
