import { beforeEach, describe, expect, it } from 'vitest'
import { tagExpense } from './lenses.js'
import { runMigrations } from './migrations.js'
import {
  createCategory,
  createExpense,
  createPanel,
  createRoute,
  createUser,
  softDeleteExpense,
  type ExpenseRow,
} from './queries.js'
import { changeReceipt, createReceipt } from './receipts.js'
import { getTaxExpenses } from './tax-expenses.js'
import { createTestDatabase } from './test-db.js'
import type { Database } from './interface.js'

let db: Database
let userId: string
let business: Place
let personal: Place

interface Place {
  panelId: string
  categoryId: string
}

async function createPlace(ownerId: string, type: 'personal' | 'business'): Promise<Place> {
  const route = await createRoute(db, ownerId, type)
  const category = await createCategory(db, route.id, 'Travel', '#00ffcc', 0)
  const panel = await createPanel(db, route.id, 'Daily', 'USD', 0)
  return { panelId: panel.id, categoryId: category.id }
}

function add(
  place: Place,
  description: string,
  date = '2026-03-02',
  sourceExpenseId?: string,
): Promise<ExpenseRow> {
  return createExpense(db, {
    ...place,
    amount: 1500,
    currency: 'USD',
    date,
    description,
    ...(sourceExpenseId && { sourceExpenseId }),
  })
}

async function attach(id: string, expenseKey: string, vendor: string | null = null): Promise<void> {
  await createReceipt(db, userId, {
    id,
    expenseKey,
    contentType: 'application/pdf',
    byteSize: 1200,
    addedAt: `2026-03-02T00:00:0${id.length}.000Z`,
    details: { vendor },
  })
}

const descriptions = async (range = {}): Promise<string[]> =>
  (await getTaxExpenses(db, userId, range)).map((expense) => expense.description)

beforeEach(async () => {
  db = createTestDatabase()
  await runMigrations(db)
  userId = (await createUser(db, 'a@example.com', 'USD')).id
  business = await createPlace(userId, 'business')
  personal = await createPlace(userId, 'personal')
})

describe('getTaxExpenses', () => {
  it('returns a business expense with what the pack shows of it', async () => {
    // #given
    const expense = await add(business, 'Example Hotel')
    await tagExpense(db, userId, expense.id, ['client'])

    // #when
    const expenses = await getTaxExpenses(db, userId)

    // #then
    expect(expenses).toEqual([
      {
        id: expense.id,
        source_expense_id: null,
        key: expense.id,
        date: '2026-03-02',
        amount: 1500,
        currency: 'USD',
        category: 'Travel',
        route_type: 'business',
        description: 'Example Hotel',
        tags: '+client',
        receipts: [],
      },
    ])
  })

  it('takes personal expenses only with the deductible tag', async () => {
    // #given
    await add(personal, 'Gym')
    await tagExpense(db, userId, (await add(personal, 'Phone')).id, ['Deductible', 'home'])
    await tagExpense(db, userId, (await add(personal, 'Gift')).id, ['nondeductible'])

    // #then
    expect(await descriptions()).toEqual(['Phone'])
  })

  it('takes the first and last day of the range, oldest first', async () => {
    // #given
    for (const date of ['2026-04-01', '2026-03-31', '2025-12-31', '2026-01-01']) {
      await add(business, date, date)
    }

    // #then
    expect(await descriptions({ from: '2026-01-01', to: '2026-03-31' })).toEqual([
      '2026-01-01',
      '2026-03-31',
    ])
  })

  it('leaves out deleted expenses and those of another person', async () => {
    // #given
    await softDeleteExpense(db, (await add(business, 'Deleted')).id)
    const other = await createUser(db, 'b@example.com', 'USD')
    await add(await createPlace(other.id, 'business'), 'Not mine')

    // #then
    expect(await descriptions()).toEqual([])
  })

  it('lists an expense’s receipts in the order they were added', async () => {
    // #given
    const expense = await add(business, 'Example Hotel')
    await attach('r22', expense.id)
    await attach('r1', expense.id, 'Example Hotel Ltd')

    // #when
    const [{ receipts }] = await getTaxExpenses(db, userId)

    // #then
    expect(receipts).toEqual([
      { id: 'r1', content_type: 'application/pdf', byte_size: 1200, vendor: 'Example Hotel Ltd' },
      { id: 'r22', content_type: 'application/pdf', byte_size: 1200, vendor: null },
    ])
  })

  it('leaves out removed receipts', async () => {
    // #given
    const expense = await add(business, 'Example Hotel')
    await attach('r1', expense.id)
    await changeReceipt(db, userId, 'r1', { deleted_at: '2026-03-03T00:00:00.000Z' })

    // #then
    expect((await getTaxExpenses(db, userId))[0].receipts).toEqual([])
  })

  it('gives each charge of a series its own receipts', async () => {
    // #given
    const first = await add(business, 'Hosting', '2026-01-05')
    await add(business, 'Hosting', '2026-02-05', first.id)
    await attach('r1', first.id)
    await attach('r22', `${first.id}:2026-02-05`)

    // #when
    const expenses = await getTaxExpenses(db, userId)

    // #then
    expect(expenses.map(({ key, receipts }) => [key, receipts.map(({ id }) => id)])).toEqual([
      [first.id, ['r1']],
      [`${first.id}:2026-02-05`, ['r22']],
    ])
  })
})
