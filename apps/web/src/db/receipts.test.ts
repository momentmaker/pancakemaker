import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { applyRemoteEntry } from '@pancakemaker/ledger/apply-entries'
import { runMigrations } from '@pancakemaker/ledger/migrations'
import { getTestDb, setupTestDb } from '../test-utils.js'
import {
  duplicateExpense,
  editExpense,
  getEditableExpense,
  removeExpense,
  removeRecurringSeries,
} from '@pancakemaker/ledger/expense-actions'
import { undoExpenseImport } from './expense-import.js'
import { expenseOccurrenceKey } from '@pancakemaker/ledger/expense-key'
import {
  createExpense,
  getUnsyncedEntries,
  softDeleteExpense,
  type ExpenseRow,
} from '@pancakemaker/ledger/queries'
import {
  changeReceipt,
  createReceipt,
  getExpenseReceipts,
  getReceipt,
  getUnlinkedReceipts,
  removeReceiptsIn,
} from '@pancakemaker/ledger/receipts'
import { generateRecurringExpenses } from '@pancakemaker/ledger/recurring-generator'
import { saveNewExpense } from '@pancakemaker/ledger/save-expense'
import { createTestDatabase } from '@pancakemaker/ledger/test-db'

const ID = '11111111-1111-4111-8111-111111111111'
let expense: ExpenseRow

async function addExpense(): Promise<ExpenseRow> {
  const { db, state } = getTestDb()
  const [panel] = await db.query<{ id: string }>(
    'SELECT id FROM panels WHERE route_id = ? AND is_default = 1',
    [state.businessRouteId],
  )
  const [category] = await db.query<{ id: string }>(
    'SELECT id FROM categories WHERE route_id = ?',
    [state.businessRouteId],
  )
  return saveNewExpense(db, state.userId, {
    panelId: panel.id,
    categoryId: category.id,
    amount: 1250,
    currency: 'USD',
    date: '2026-01-05',
  })
}

function attach(id: string, expenseKey: string | null): Promise<boolean> {
  const { db, state } = getTestDb()
  return createReceipt(db, state.userId, {
    id,
    expenseKey,
    contentType: 'image/jpeg',
    byteSize: 100,
  })
}

beforeEach(async () => {
  await setupTestDb()
  expense = await addExpense()
})

describe('receipts', () => {
  it('queues a new receipt for sync', async () => {
    // #when
    await attach(ID, expense.id)

    // #then
    const entry = (await getUnsyncedEntries(getTestDb().db)).at(-1)!
    expect(entry).toMatchObject({ table_name: 'receipts', record_id: ID, action: 'create' })
    expect(JSON.parse(entry.payload)).toMatchObject({ expense_key: expense.id, unclear: '[]' })
  })

  it('logs the details of a new receipt once, for every device', async () => {
    // #given
    const { db, state } = getTestDb()
    const details = {
      vendor: 'Corner Cafe',
      receipt_date: '2026-01-05',
      total: 1250,
      currency: 'USD',
      scan_status: 'done' as const,
    }

    // #when
    await createReceipt(db, state.userId, {
      id: ID,
      expenseKey: expense.id,
      contentType: 'image/jpeg',
      byteSize: 100,
      details,
    })

    // #then
    const entries = (await getUnsyncedEntries(db)).filter((e) => e.table_name === 'receipts')
    expect(entries.map((entry) => entry.action)).toEqual(['create'])

    const otherDevice = createTestDatabase()
    await runMigrations(otherDevice)
    await applyRemoteEntry(otherDevice, entries[0] as Parameters<typeof applyRemoteEntry>[1])
    const received = await getReceipt(otherDevice, ID)
    expect(received).toMatchObject({ ...details, expense_key: expense.id })
    expect(received).toEqual(await getReceipt(db, ID))
  })

  it('leaves the details that were not given empty', async () => {
    // #given
    const { db, state } = getTestDb()

    // #when
    await createReceipt(db, state.userId, {
      id: ID,
      expenseKey: null,
      contentType: 'image/jpeg',
      byteSize: 100,
      details: { vendor: 'Corner Cafe' },
    })

    // #then
    expect(await getReceipt(db, ID)).toMatchObject({
      vendor: 'Corner Cafe',
      receipt_date: null,
      total: null,
      currency: null,
      scan_status: 'none',
    })
  })

  it('creates a receipt once when it is repeated', async () => {
    // #when
    const results = [await attach(ID, expense.id), await attach(ID, expense.id)]

    // #then
    expect(results).toEqual([true, false])
    expect(await getExpenseReceipts(getTestDb().db, expense.id)).toHaveLength(1)
  })

  it('puts a receipt in the tray when its expense was removed while it waited', async () => {
    // #given
    const { db, state } = getTestDb()
    await removeExpense(db, state.userId, (await getEditableExpense(db, state.userId, expense.id))!)

    // #when
    await attach(ID, expense.id)

    // #then
    expect((await getUnlinkedReceipts(db)).map((r) => r.id)).toEqual([ID])
  })

  it('leaves the expense unchanged when a receipt is attached', async () => {
    // #given
    const { db, state } = getTestDb()
    const before = await getEditableExpense(db, state.userId, expense.id)
    await attach(ID, null)

    // #when
    await changeReceipt(db, state.userId, ID, { expense_key: expense.id })

    // #then
    expect(await getEditableExpense(db, state.userId, expense.id)).toEqual(before)
  })

  it('removes receipts with their expense and restores them with Undo', async () => {
    // #given
    const { db, state } = getTestDb()
    await attach(ID, expense.id)

    // #when
    const undo = await removeExpense(
      db,
      state.userId,
      (await getEditableExpense(db, state.userId, expense.id))!,
    )
    const whileRemoved = await getExpenseReceipts(db, expense.id)
    await undo.undo()

    // #then
    expect(whileRemoved).toEqual([])
    expect(await getExpenseReceipts(db, expense.id)).toHaveLength(1)
  })

  it('does not bring back a receipt that was removed before the expense was', async () => {
    // #given
    const { db, state } = getTestDb()
    await attach(ID, expense.id)
    await changeReceipt(db, state.userId, ID, { deleted_at: '2026-01-06T00:00:00.000Z' })
    const undo = await removeExpense(
      db,
      state.userId,
      (await getEditableExpense(db, state.userId, expense.id))!,
    )

    // #when
    await undo.undo()

    // #then
    expect(await getExpenseReceipts(db, expense.id)).toEqual([])
  })

  it('removes receipts when an import is undone', async () => {
    // #given
    const { db, state } = getTestDb()
    await attach(ID, expense.id)

    // #when
    await undoExpenseImport(db, state.userId, [expense.id])

    // #then
    expect((await getReceipt(db, ID))?.deleted_at).not.toBeNull()
  })

  it('removes receipts when their category is deleted with its expenses', async () => {
    // #given
    const { db, state } = getTestDb()
    await attach(ID, expense.id)

    // #when
    await removeReceiptsIn(db, state.userId, 'category_id', expense.category_id)

    // #then
    expect((await getReceipt(db, ID))?.deleted_at).not.toBeNull()
  })

  it('stays attached after the expense is edited', async () => {
    // #given
    const { db, state } = getTestDb()
    await attach(ID, expense.id)

    // #when
    const editable = (await getEditableExpense(db, state.userId, expense.id))!
    await editExpense(db, state.userId, editable, {
      amount: 1300,
      description: 'Lunch',
      date: '2026-01-07',
      panelId: expense.panel_id,
      categoryId: expense.category_id,
    })

    // #then
    expect(await getExpenseReceipts(db, expense.id)).toHaveLength(1)
  })

  it('leaves other receipts alone when an expense without any is removed', async () => {
    // #given
    const { db, state } = getTestDb()
    const other = await addExpense()
    await attach(ID, other.id)

    // #when
    await removeExpense(db, state.userId, (await getEditableExpense(db, state.userId, expense.id))!)

    // #then
    expect(await getExpenseReceipts(db, other.id)).toHaveLength(1)
    expect((await getUnsyncedEntries(db)).at(-1)).toMatchObject({
      table_name: 'expenses',
      record_id: expense.id,
      action: 'delete',
    })
  })

  describe('after sync returns the device its own delete', () => {
    afterEach(() => {
      vi.useRealTimers()
    })

    it('restores the expense and its receipt with Undo', async () => {
      // #given
      const { db, state } = getTestDb()
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime('2026-01-06T00:00:00.000Z')
      await attach(ID, expense.id)
      const undo = await removeExpense(
        db,
        state.userId,
        (await getEditableExpense(db, state.userId, expense.id))!,
      )
      vi.setSystemTime('2026-01-06T00:00:05.000Z')
      const sent = (await getUnsyncedEntries(db)).filter((e) => e.action === 'delete')
      for (const entry of sent)
        await applyRemoteEntry(db, entry as Parameters<typeof applyRemoteEntry>[1])

      // #when
      await undo.undo()

      // #then
      expect((await getEditableExpense(db, state.userId, expense.id))?.deleted_at).toBeNull()
      expect(await getExpenseReceipts(db, expense.id)).toHaveLength(1)
    })
  })

  it('removes a duplicate’s receipts when the duplication is undone', async () => {
    // #given
    const { db, state } = getTestDb()
    const original = (await getEditableExpense(db, state.userId, expense.id))!
    const duplicated = await duplicateExpense(db, state.userId, original, expense.panel_id)
    const [copy] = await db.query<{ id: string }>('SELECT id FROM expenses WHERE id != ?', [
      expense.id,
    ])
    await attach(ID, copy.id)

    // #when
    await duplicated.undo()

    // #then
    expect((await getReceipt(db, ID))?.deleted_at).not.toBeNull()
  })

  it('removes receipts of stopped charges and restores them with Undo', async () => {
    // #given
    const { db, state } = getTestDb()
    const [panel] = await db.query<{ id: string }>(
      "SELECT id FROM panels WHERE route_id = ? AND recurrence_type = 'monthly'",
      [state.businessRouteId],
    )
    await createExpense(db, {
      panelId: panel.id,
      categoryId: expense.category_id,
      amount: 900,
      currency: 'USD',
      date: '2026-01-01',
      recurrenceDay: 1,
    })
    await generateRecurringExpenses(db, '2026-03-15')
    const [february] = await db.query<ExpenseRow>(
      "SELECT * FROM expenses WHERE date = '2026-02-01'",
    )
    const key = expenseOccurrenceKey(february)
    await attach(ID, key)

    // #when
    const undo = await removeRecurringSeries(
      db,
      state.userId,
      (await getEditableExpense(db, state.userId, february.id))!,
    )
    const whileStopped = await getExpenseReceipts(db, key)
    await undo.undo()

    // #then
    expect(whileStopped).toEqual([])
    expect((await getExpenseReceipts(db, key)).map((r) => r.id)).toEqual([ID])
  })

  describe('when the generator removes charges past a series end date', () => {
    async function seriesEndedOn(endDate: string, attachTo: string): Promise<string> {
      const { db, state } = getTestDb()
      const [panel] = await db.query<{ id: string }>(
        "SELECT id FROM panels WHERE route_id = ? AND recurrence_type = 'monthly'",
        [state.businessRouteId],
      )
      const series = await createExpense(db, {
        panelId: panel.id,
        categoryId: expense.category_id,
        amount: 900,
        currency: 'USD',
        date: '2026-01-01',
        recurrenceDay: 1,
      })
      await generateRecurringExpenses(db, '2026-03-15')
      const key = `${series.id}:${attachTo}`
      await attach(ID, key)
      await db.execute('UPDATE expenses SET recurrence_end_date = ? WHERE id = ?', [
        endDate,
        series.id,
      ])
      return key
    }

    it('moves a receipt on a removed charge to the tray and queues it for sync', async () => {
      // #given
      const { db } = getTestDb()
      await seriesEndedOn('2026-02-01', '2026-03-01')

      // #when
      await generateRecurringExpenses(db, '2026-03-15')

      // #then
      expect((await getUnlinkedReceipts(db)).map((r) => r.id)).toEqual([ID])
      const entry = (await getUnsyncedEntries(db)).at(-1)!
      expect(entry).toMatchObject({ table_name: 'receipts', record_id: ID, action: 'update' })
      expect(JSON.parse(entry.payload)).toMatchObject({ expense_key: null })
    })

    it('keeps a receipt on a charge up to the end date', async () => {
      // #given
      const { db } = getTestDb()
      const key = await seriesEndedOn('2026-02-01', '2026-02-01')

      // #when
      await generateRecurringExpenses(db, '2026-03-15')

      // #then
      expect((await getExpenseReceipts(db, key)).map((r) => r.id)).toEqual([ID])
    })

    it('leaves an already removed receipt removed', async () => {
      // #given
      const { db, state } = getTestDb()
      const key = await seriesEndedOn('2026-02-01', '2026-03-01')
      const deletedAt = '2026-03-02T00:00:00.000Z'
      await changeReceipt(db, state.userId, ID, { deleted_at: deletedAt })

      // #when
      await generateRecurringExpenses(db, '2026-03-15')

      // #then
      expect(await getReceipt(db, ID)).toMatchObject({ expense_key: key, deleted_at: deletedAt })
    })
  })
})
