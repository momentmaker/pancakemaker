import { describe, it, expect, beforeEach } from 'vitest'
import type { Database } from '@pancakemaker/ledger/interface'
import { tagExpense } from '@pancakemaker/ledger/lenses'
import { runMigrations } from '@pancakemaker/ledger/migrations'
import { softDeleteExpense } from '@pancakemaker/ledger/queries'
import { changeReceipt, createReceipt } from '@pancakemaker/ledger/receipts'
import { generateRecurringExpenses } from '@pancakemaker/ledger/recurring-generator'
import { saveNewExpense, type NewExpenseInput } from '@pancakemaker/ledger/save-expense'
import { seedDefaultData } from '@pancakemaker/ledger/seed'
import { durableDatabase } from './durable-database.js'
import {
  changeView,
  fullChangeView,
  isSameExpense,
  isSameReceipt,
  readCategory,
  readExpense,
  readReceipt,
  type Change,
  type ExpenseSnapshot,
  type ReceiptSnapshot,
} from './snapshots.js'
import { createTestSqlStore } from './test-sql-store.js'

let db: Database
let userId: string

interface Place {
  categoryId: string
  category: string
  color: string
  panelId: string
  panel: string
}

beforeEach(async () => {
  db = durableDatabase(createTestSqlStore())
  await runMigrations(db)
  ;({ userId } = await seedDefaultData(db, 'a@example.com'))
})

async function place(route: 'personal' | 'business'): Promise<Place> {
  const [found] = await db.query<Place>(
    `SELECT c.id AS categoryId, c.name AS category, c.color, p.id AS panelId, p.name AS panel
     FROM routes r JOIN categories c ON c.route_id = r.id JOIN panels p ON p.route_id = r.id
     WHERE r.type = ? AND p.recurrence_type IS NULL ORDER BY c.sort_order, p.sort_order LIMIT 1`,
    [route],
  )
  return found
}

async function add(input: Partial<NewExpenseInput> = {}): Promise<string> {
  const { panelId, categoryId } = await place('personal')
  const expense = await saveNewExpense(db, userId, {
    panelId,
    categoryId,
    amount: 1250,
    currency: 'USD',
    date: '2026-10-05',
    description: 'Corner Cafe',
    ...input,
  })
  return expense.id
}

/** A series from August, with the ID of its charge in October. */
async function addSeries(): Promise<{ seriesId: string; chargeId: string }> {
  const [monthly] = await db.query<{ id: string }>(
    `SELECT p.id FROM panels p JOIN routes r ON r.id = p.route_id
     WHERE r.type = 'personal' AND p.recurrence_type = 'monthly'`,
  )
  const seriesId = await add({
    panelId: monthly.id,
    date: '2026-08-05',
    isRecurring: true,
    recurrenceType: 'monthly',
    recurrenceDay: 5,
  })
  await generateRecurringExpenses(db, '2026-10-20')
  const [charge] = await db.query<{ id: string }>(
    "SELECT id FROM expenses WHERE source_expense_id = ? AND date = '2026-10-05'",
    [seriesId],
  )
  return { seriesId, chargeId: charge.id }
}

function addReceipt(id: string, expenseKey: string, addedAt: string): Promise<boolean> {
  return createReceipt(db, userId, {
    id,
    expenseKey,
    contentType: 'image/jpeg',
    byteSize: 100,
    addedAt,
  })
}

describe('readExpense', () => {
  it('reads the values, the names, the tags and the receipts', async () => {
    // #given
    const { categoryId, category, panelId, panel } = await place('business')
    const id = await add({ panelId, categoryId })
    await tagExpense(db, userId, id, ['trip'])
    await addReceipt('receipt-1', id, '2026-10-05T10:00:00.000Z')

    // #then
    expect(await readExpense(db, id)).toEqual({
      date: '2026-10-05',
      amount: 1250,
      currency: 'USD',
      description: 'Corner Cafe',
      category_id: categoryId,
      category,
      panel_id: panelId,
      panel,
      route: 'business',
      tags: ['trip'],
      receipts: ['receipt-1'],
    })
  })

  it('lists each tag once, in order', async () => {
    // #given
    const id = await add()
    await tagExpense(db, userId, id, ['work', 'coffee'])
    await db.execute(
      "INSERT INTO tags (id, user_id, name, created_at) VALUES ('tag-2', ?, 'Coffee', '2026-10-05')",
      [userId],
    )
    await db.execute("INSERT INTO expense_tags (expense_id, tag_id) VALUES (?, 'tag-2')", [id])

    // #then
    expect((await readExpense(db, id))?.tags).toEqual(['coffee', 'work'])
  })

  it('finds the receipts of a generated charge', async () => {
    // #given
    const { seriesId, chargeId } = await addSeries()
    await addReceipt('receipt-1', `${seriesId}:2026-10-05`, '2026-10-05T10:00:00.000Z')

    // #then
    expect((await readExpense(db, chargeId))?.receipts).toEqual(['receipt-1'])
  })

  it('lists live receipts from the oldest', async () => {
    // #given
    const id = await add()
    await addReceipt('receipt-1', id, '2026-10-07T10:00:00.000Z')
    await addReceipt('receipt-2', id, '2026-10-06T10:00:00.000Z')
    await addReceipt('receipt-3', id, '2026-10-05T10:00:00.000Z')
    await changeReceipt(db, userId, 'receipt-3', { deleted_at: '2026-10-08T10:00:00.000Z' })

    // #then
    expect((await readExpense(db, id))?.receipts).toEqual(['receipt-2', 'receipt-1'])
  })

  it('gives nothing for a deleted expense', async () => {
    // #given
    const id = await add()
    await softDeleteExpense(db, id)

    // #then
    expect(await readExpense(db, id)).toBeNull()
  })

  it('gives nothing for an unknown expense', async () => {
    expect(await readExpense(db, 'unknown')).toBeNull()
  })
})

describe('readCategory', () => {
  it('reads the name, the color and the route', async () => {
    // #given
    const { categoryId, category, color } = await place('business')

    // #then
    expect(await readCategory(db, categoryId)).toEqual({ name: category, color, route: 'business' })
  })

  it('gives nothing for an unknown category', async () => {
    expect(await readCategory(db, 'unknown')).toBeNull()
  })
})

describe('isSameExpense', () => {
  const expense: ExpenseSnapshot = {
    date: '2026-10-05',
    amount: 1250,
    currency: 'USD',
    description: 'Corner Cafe',
    category_id: 'category-1',
    category: 'Food',
    panel_id: 'panel-1',
    panel: 'Daily',
    route: 'personal',
    tags: ['coffee', 'work'],
    receipts: ['receipt-1'],
  }

  it.each<Partial<ExpenseSnapshot>>([
    {},
    { category: 'Eating out' },
    { panel: 'Every day' },
    { tags: ['work', 'coffee'] },
  ])('is the same with %j', (change) => {
    expect(isSameExpense(expense, { ...expense, ...change })).toBe(true)
  })

  it.each<Partial<ExpenseSnapshot>>([
    { date: '2026-10-06' },
    { amount: 1251 },
    { currency: 'EUR' },
    { description: null },
    { category_id: 'category-2' },
    { panel_id: 'panel-2' },
    { route: 'business' },
    { tags: ['coffee'] },
    { tags: ['coffee', 'home'] },
    { receipts: [] },
    { receipts: ['receipt-2'] },
  ])('differs with %j', (change) => {
    expect(isSameExpense(expense, { ...expense, ...change })).toBe(false)
  })
})

const RECEIPT: ReceiptSnapshot = {
  expense_key: 'series-1:2026-10-05',
  expense_id: 'expense-1',
  expense: 'Corner Cafe',
  vendor: 'Corner Cafe',
  date: '2026-10-05',
  total: 1250,
  currency: 'USD',
  scan_status: 'done',
  unclear: ['total'],
}

describe('readReceipt', () => {
  it('reads the details and the expense it is on', async () => {
    // #given
    const expense = await add()
    await addReceipt('receipt-1', expense, '2026-10-05T10:00:00.000Z')
    const details = { vendor: 'Corner Cafe', receipt_date: '2026-10-05', total: 0, currency: 'USD' }
    const read = { scan_status: 'done', unclear: '["total"]' } as const
    await changeReceipt(db, userId, 'receipt-1', { ...details, ...read })

    // #then
    expect(await readReceipt(db, 'receipt-1')).toEqual({
      ...RECEIPT,
      expense_key: expense,
      expense_id: expense,
      total: 0,
    })
  })

  it('has no expense in the tray', async () => {
    // #given
    await addReceipt('receipt-1', 'unknown', '2026-10-05T10:00:00.000Z')

    // #then
    expect(await readReceipt(db, 'receipt-1')).toEqual({
      expense_key: null,
      expense_id: null,
      expense: null,
      vendor: null,
      date: null,
      total: null,
      currency: null,
      scan_status: 'none',
      unclear: [],
    })
  })

  it('finds the charge of a series, and its first expense', async () => {
    // #given
    const { seriesId, chargeId } = await addSeries()
    await addReceipt('receipt-1', `${seriesId}:2026-10-05`, '2026-10-05T10:00:00.000Z')
    await addReceipt('receipt-2', seriesId, '2026-08-05T10:00:00.000Z')

    // #then
    expect(await readReceipt(db, 'receipt-1')).toMatchObject({
      expense_key: `${seriesId}:2026-10-05`,
      expense_id: chargeId,
    })
    expect(await readReceipt(db, 'receipt-2')).toMatchObject({ expense_id: seriesId })
  })

  it('finds no expense when it is deleted or the key is a charge’s own ID', async () => {
    // #given
    const deleted = await add()
    const { seriesId, chargeId } = await addSeries()
    const keys = [deleted, `${seriesId}:2026-10-05`]
    for (const key of keys) await addReceipt(`on-${key}`, key, '2026-10-05T10:00:00.000Z')
    await addReceipt('receipt-1', seriesId, '2026-10-05T10:00:00.000Z')
    await changeReceipt(db, userId, 'receipt-1', { expense_key: chargeId })
    for (const id of [deleted, chargeId]) await softDeleteExpense(db, id)

    // #then
    for (const key of keys) {
      expect(await readReceipt(db, `on-${key}`)).toMatchObject({
        expense_key: key,
        expense_id: null,
        expense: null,
      })
    }
    await db.execute('UPDATE expenses SET deleted_at = NULL')
    expect(await readReceipt(db, 'receipt-1')).toMatchObject({
      expense_key: chargeId,
      expense_id: null,
    })
  })

  it('looks the expense up by an index', async () => {
    // #given
    const { seriesId } = await addSeries()
    await addReceipt('receipt-1', `${seriesId}:2026-10-05`, '2026-10-05T10:00:00.000Z')
    const steps: string[] = []
    const explaining: Database = {
      ...db,
      query: async (sql, values) => {
        const plan = await db.query<{ detail: string }>(`EXPLAIN QUERY PLAN ${sql}`, values)
        steps.push(...plan.map((step) => step.detail))
        return db.query(sql, values)
      },
    }

    // #when
    await readReceipt(explaining, 'receipt-1')

    // #then
    expect(steps.join()).toContain('idx_expenses_source')
    expect(steps.join()).not.toContain('SCAN')
  })

  it('gives nothing for a removed or unknown receipt', async () => {
    // #given
    await addReceipt('receipt-1', await add(), '2026-10-05T10:00:00.000Z')
    await changeReceipt(db, userId, 'receipt-1', { deleted_at: '2026-10-08T10:00:00.000Z' })

    // #then
    expect(await readReceipt(db, 'receipt-1')).toBeNull()
    expect(await readReceipt(db, 'unknown')).toBeNull()
  })
})

describe('isSameReceipt', () => {
  it.each<Partial<ReceiptSnapshot>>([
    {},
    { expense: 'Lunch' },
    { expense_id: 'expense-of-another-device' },
    { scan_status: 'failed' },
    { unclear: [] },
  ])('is the same with %j', (change) => {
    expect(isSameReceipt(RECEIPT, { ...RECEIPT, ...change })).toBe(true)
  })

  it.each<Partial<ReceiptSnapshot>>([
    { expense_key: null },
    { vendor: null },
    { date: '2026-10-06' },
    { total: 0 },
    { currency: 'EUR' },
  ])('differs with %j', (change) => {
    expect(isSameReceipt(RECEIPT, { ...RECEIPT, ...change })).toBe(false)
  })
})

describe('the view of a receipt', () => {
  const change = (before: ReceiptSnapshot | null, after: ReceiptSnapshot | null): Change => ({
    table: 'receipts',
    id: 'receipt-1',
    before,
    after,
  })
  const shown = {
    expense_id: 'expense-1',
    expense: 'Corner Cafe',
    vendor: 'Corner Cafe',
    date: '2026-10-05',
    total: '12.50',
    currency: 'USD',
  }
  const IN_TRAY = { ...RECEIPT, expense_key: null, expense_id: null, expense: null, total: null }
  const shownInTray = { ...shown, expense_id: null, expense: null, total: null }
  const view = { type: 'receipt', id: 'receipt-1', version: null }

  it.each([
    ['the person', fullChangeView],
    ['an AI', changeView],
  ])('shows %s every field of one that was added or removed', (_name, show) => {
    expect(show(change(null, RECEIPT))).toEqual({
      ...view,
      kind: 'added',
      before: null,
      after: shown,
    })
    expect(show(change(IN_TRAY, null))).toEqual({
      ...view,
      kind: 'deleted',
      before: shownInTray,
      after: null,
    })
  })

  it('shows the person every field of a changed one, and an AI only what differs', () => {
    // #given
    const linked = change(IN_TRAY, RECEIPT)

    // #then
    expect(fullChangeView(linked)).toEqual({
      ...view,
      kind: 'changed',
      before: shownInTray,
      after: shown,
    })
    expect(changeView(linked)).toEqual({
      ...view,
      kind: 'changed',
      before: { expense_id: null, expense: null, total: null },
      after: { expense_id: 'expense-1', expense: 'Corner Cafe', total: '12.50' },
    })
  })
})
