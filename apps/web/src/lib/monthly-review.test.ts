import { describe, expect, it } from 'vitest'
import type { DashboardExpenseRow } from '@pancakemaker/ledger/queries'
import {
  comparableExpenses,
  compareMonthlySpending,
  summarizeMonthlyActivity,
} from './monthly-review'

it('counts days with no logged expenses and adds together purchases on the same day', () => {
  const rows = [
    expense('2026-03-04', 500, 'Coffee'),
    expense('2026-03-04', 800, 'Lunch'),
    expense('2026-03-07', 0, 'Adjustment'),
  ]
  expect(summarizeMonthlyActivity(rows, 10, (amount) => amount)).toEqual({
    daysWithoutExpenses: 8,
    biggest: { date: '2026-03-04', amount: 1300 },
  })
})

function expense(
  date: string,
  amount: number,
  description: string,
  category = 'travel',
): DashboardExpenseRow {
  return {
    id: `${date}-${description}`,
    date,
    amount,
    description,
    currency: 'USD',
    panel_id: 'daily',
    panel_name: 'Daily',
    category_id: category,
    category_name: category,
    category_color: '#0aa',
    route_id: 'personal',
    panel_recurrence_type: null,
  }
}

describe('monthly review', () => {
  it('compares equal portions of an in-progress month and attributes changes to logged expenses', () => {
    const current = [
      expense('2026-03-04', 30000, 'Hotel'),
      expense('2026-03-08', 2000, 'Train'),
      expense('2026-03-28', 90000, 'Future booking'),
    ]
    const previous = [
      expense('2026-02-04', 15000, 'hotel'),
      expense('2026-02-08', 2000, 'Train'),
      expense('2026-02-28', 90000, 'Another booking'),
    ]
    const [result] = compareMonthlySpending(
      comparableExpenses(current, 10),
      comparableExpenses(previous, 10),
      (amount) => amount,
    )
    expect(result).toMatchObject({
      id: 'travel',
      difference: 15000,
      driver: { description: 'Hotel', difference: 15000 },
    })
    expect(result.current.expenses.map(({ description }) => description)).toEqual([
      'Hotel',
      'Train',
    ])
  })

  it('includes a category that only had expenses in the prior month', () => {
    const [result] = compareMonthlySpending(
      [],
      [expense('2026-02-01', 425, 'Coffee', 'dining')],
      (amount) => amount,
    )
    expect(result).toMatchObject({ id: 'dining', difference: -425, current: { expenses: [] } })
  })
})
