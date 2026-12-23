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
import { isSameExpense, readCategory, readExpense, type ExpenseSnapshot } from './snapshots.js'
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
    await addReceipt('receipt-1', `${seriesId}:2026-10-05`, '2026-10-05T10:00:00.000Z')

    // #then
    expect((await readExpense(db, charge.id))?.receipts).toEqual(['receipt-1'])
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
