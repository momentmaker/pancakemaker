import { expect, vi } from 'vitest'
import { createTestDatabase } from '@pancakemaker/ledger/test-db'
import { runMigrations } from '@pancakemaker/ledger/migrations'
import { seedDefaultData } from '@pancakemaker/ledger/seed'
import type { Database } from '@pancakemaker/ledger/interface'
import {
  editExpense,
  getEditableExpense,
  type EditableExpense,
} from '@pancakemaker/ledger/expense-actions'
import { createCategory, logSyncEntry, type ExpenseRow } from '@pancakemaker/ledger/queries'
import { generateRecurringExpenses } from '@pancakemaker/ledger/recurring-generator'
import { saveNewExpense } from '@pancakemaker/ledger/save-expense'
import { reconcileAfterAuth } from './reconcile.js'
import { createSyncEngine } from './sync-engine.js'
import { installFakeSyncServer, type FakeSyncServer } from './test-sync-server.js'
import { storeToken } from './api-client.js'

export const USER = { id: 'server-user-id', email: 'real@email.com', baseCurrency: 'USD' }

export interface Device {
  db: Database
  storage: Record<string, string>
}

export function nextMoment(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 5))
}

// Each device keeps its own sync cursor, so its stored values are swapped in around its work.
export async function on<T>(device: Device, work: () => Promise<T>): Promise<T> {
  localStorage.clear()
  for (const [key, value] of Object.entries(device.storage)) localStorage.setItem(key, value)
  const result = await work()
  device.storage = Object.fromEntries(
    Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)!).map((key) => [
      key,
      localStorage.getItem(key)!,
    ]),
  )
  return result
}

export async function sync(device: Device): Promise<void> {
  await on(device, async () => {
    const engine = createSyncEngine(device.db)
    await engine.sync(true)
    engine.stop()
  })
}

export async function localDevice(): Promise<Device> {
  const device: Device = { db: createTestDatabase(), storage: {} }
  await runMigrations(device.db)
  await seedDefaultData(device.db, 'local@pancakemaker.app', 'USD')
  return device
}

export async function signIn(device: Device): Promise<void> {
  await on(device, async () => {
    storeToken('test-token')
    await reconcileAfterAuth(device.db, USER)
  })
  await sync(device)
}

export async function signedInDevice(): Promise<Device> {
  const device = await localDevice()
  await signIn(device)
  return device
}

export function setUpFakeServer(): FakeSyncServer {
  localStorage.clear()
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
  vi.spyOn(console, 'log').mockImplementation(() => {})
  return installFakeSyncServer()
}

export const TODAY = '2026-12-22'

export async function deviceWithSeries(): Promise<{
  laptop: Device
  bills: string
  food: string
}> {
  const laptop = await signedInDevice()
  const [panel] = await laptop.db.query<{ id: string; route_id: string }>(
    `SELECT p.id, p.route_id FROM panels p JOIN routes r ON r.id = p.route_id
     WHERE r.type = 'personal' AND p.recurrence_type = 'monthly'`,
  )
  const add = async (name: string): Promise<string> => {
    const category = await createCategory(laptop.db, panel.route_id, name, '#fff', 50)
    await logSyncEntry(laptop.db, USER.id, 'categories', category.id, 'create', { ...category })
    return category.id
  }
  const bills = await add('Bills')
  const food = await add('Food')
  await saveNewExpense(laptop.db, USER.id, {
    panelId: panel.id,
    categoryId: bills,
    amount: 5000,
    currency: 'USD',
    date: '2026-10-05',
    description: 'power',
    isRecurring: true,
    recurrenceType: 'monthly',
  })
  await generateRecurringExpenses(laptop.db, TODAY)
  await sync(laptop)
  return { laptop, bills, food }
}

export async function firstCharge(device: Device): Promise<EditableExpense> {
  const [row] = await device.db.query<ExpenseRow>(
    'SELECT * FROM expenses WHERE source_expense_id IS NULL',
  )
  return (await getEditableExpense(device.db, USER.id, row.id))!
}

export async function occurrence(device: Device, date: string): Promise<EditableExpense> {
  const [row] = await device.db.query<ExpenseRow>(
    'SELECT * FROM expenses WHERE date = ? AND source_expense_id IS NOT NULL',
    [date],
  )
  return (await getEditableExpense(device.db, USER.id, row.id))!
}

export async function changeOccurrence(
  device: Device,
  date: string,
  change: { amount?: number; categoryId?: string },
): Promise<void> {
  const expense = await occurrence(device, date)
  await editExpense(device.db, USER.id, expense, {
    panelId: expense.panel_id,
    categoryId: change.categoryId ?? expense.category_id,
    amount: change.amount ?? expense.amount,
    date,
    description: expense.description ?? '',
  })
}

export async function liveCharges(device: Device): Promise<string[]> {
  const rows = await device.db.query<ExpenseRow>(
    'SELECT * FROM expenses WHERE deleted_at IS NULL ORDER BY date',
  )
  return rows.map((row) => `${row.date} ${row.amount}`)
}

// Like the app, which adds the charges that are due after each sync.
export async function syncAndGenerate(device: Device, today: string): Promise<void> {
  await sync(device)
  await generateRecurringExpenses(device.db, today)
  await sync(device)
  await nextMoment()
}

// Syncs until everything has arrived, then checks that both devices and a new one agree, also on
// what they show where, and that they don't keep answering each other.
export async function settle(
  server: FakeSyncServer,
  devices: Device[],
  today: string,
): Promise<string[]> {
  for (let round = 0; round < 3; round++) {
    for (const device of devices) await syncAndGenerate(device, today)
  }
  const sent = server.entries.length
  for (const device of devices) await syncAndGenerate(device, today)
  const tablet = await signedInDevice()
  await syncAndGenerate(tablet, today)
  expect(server.entries).toHaveLength(sent)
  const places = (device: Device): Promise<unknown[]> =>
    device.db.query(
      `SELECT id, date, amount, category_id, panel_id FROM expenses
       WHERE deleted_at IS NULL ORDER BY id`,
    )
  const [first, ...others] = [...devices, tablet]
  for (const device of others) expect(await places(device)).toEqual(await places(first))
  return liveCharges(first)
}
