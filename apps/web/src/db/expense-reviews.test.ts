import { describe, expect, it } from 'vitest'
import { applyRemoteEntry } from '@pancakemaker/ledger/apply-entries'
import { summarizeExpenseReviews } from '@pancakemaker/ledger/expense-review'
import { createBackup, restoreBackup } from './backup'
import { saveExpenseReview } from '@pancakemaker/ledger/expense-reviews'
import { runMigrations } from '@pancakemaker/ledger/migrations'
import {
  createExpense,
  getCategoriesByRoute,
  getExpensesByCategory,
  getPanelsByRoute,
} from '@pancakemaker/ledger/queries'
import { generateRecurringExpenses } from '@pancakemaker/ledger/recurring-generator'
import { saveNewExpense } from '@pancakemaker/ledger/save-expense'
import { seedDefaultData } from '@pancakemaker/ledger/seed'
import { createTestDatabase } from '@pancakemaker/ledger/test-db'

async function setup() {
  const db = createTestDatabase()
  await runMigrations(db)
  const { userId, personalRouteId } = await seedDefaultData(db, 'review@example.test')
  const [category] = await getCategoriesByRoute(db, personalRouteId)
  const panels = await getPanelsByRoute(db, personalRouteId)
  const panel = panels.find((item) => !item.recurrence_type)!
  return {
    db,
    userId,
    panels,
    input: {
      categoryId: category.id,
      panelId: panel.id,
      amount: 2400,
      currency: panel.currency,
      date: '2026-01-10',
    },
  }
}

describe('expense reviews', () => {
  it('keeps the plan, recorded uses, and optional answer independent through backup and restore', async () => {
    const source = await setup()
    const expense = await saveNewExpense(source.db, source.userId, {
      ...source.input,
      review: { planned_uses: 8, buy_again: 'maybe' },
    })
    await saveExpenseReview(source.db, source.userId, expense, { actual_uses: 0 })
    const logged = await saveExpenseReview(source.db, source.userId, expense, 'increment')
    expect(logged).toMatchObject({ planned_uses: 8, actual_uses: 1, buy_again: 'maybe' })

    await saveExpenseReview(source.db, source.userId, expense, { buy_again: null })
    const target = await setup()
    await restoreBackup(target.db, target.userId, await createBackup(source.db))
    const [restored] = await target.db.query('SELECT * FROM expense_reviews')
    expect(restored).toMatchObject({ planned_uses: 8, actual_uses: 1, buy_again: null })
  })

  it('applies review patches before a recurring expense is generated without copying them to later charges', async () => {
    const { db, userId, input, panels } = await setup()
    const source = await createExpense(db, {
      ...input,
      panelId: panels.find((panel) => panel.recurrence_type === 'monthly')!.id,
    })
    const recordId = `${source.id}:2026-02-10`
    const timestamp = '2026-02-12T12:00:00.000Z'
    await applyRemoteEntry(db, {
      id: 'review-entry',
      table_name: 'expense_reviews',
      record_id: recordId,
      action: 'update',
      payload: JSON.stringify({ id: recordId, buy_again: 'no', updated_at: timestamp }),
      local_timestamp: timestamp,
      server_timestamp: timestamp,
    })

    await generateRecurringExpenses(db, '2026-03-10')
    const [february] = await getExpensesByCategory(db, input.categoryId, '2026-02')
    await saveExpenseReview(db, userId, february, { actual_uses: 2 })
    const [updated] = await getExpensesByCategory(db, input.categoryId, '2026-02')
    const [march] = await getExpensesByCategory(db, input.categoryId, '2026-03')
    expect(updated).toMatchObject({ buy_again: 'no', actual_uses: 2 })
    expect(march).toMatchObject({ buy_again: null, actual_uses: null })
  })

  it('keeps unreviewed spend in the total and keeps refunds out of the review totals', () => {
    const summary = summarizeExpenseReviews(
      [
        { amount: 12000, currency: 'USD', buy_again: 'yes' },
        { amount: 8000, currency: 'EUR', buy_again: 'maybe' },
        { amount: 2000, currency: 'USD', buy_again: 'no' },
        { amount: 6000, currency: 'USD', buy_again: null },
        { amount: -2000, currency: 'USD', buy_again: 'no' },
      ],
      (amount, currency) => (currency === 'EUR' ? amount / 2 : amount),
    )
    expect(summary).toEqual({
      reviewed: 18000,
      total: 24000,
      count: 3,
      groups: {
        yes: { amount: 12000, count: 1 },
        maybe: { amount: 4000, count: 1 },
        no: { amount: 2000, count: 1 },
      },
    })
  })
})
