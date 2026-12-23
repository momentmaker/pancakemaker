import type { DashboardExpenseRow } from '@pancakemaker/ledger/queries'

interface ReviewSide {
  total: number
  expenses: DashboardExpenseRow[]
}

export interface SpendingChange {
  id: string
  label: string
  current: ReviewSide
  previous: ReviewSide
  difference: number
  driver?: { description: string; difference: number }
}

function spendingDriver(
  change: SpendingChange,
  convert: (amount: number, currency: string) => number,
) {
  const descriptions = new Map<string, { description: string; difference: number }>()
  for (const [side, sign] of [
    [change.current, 1],
    [change.previous, -1],
  ] as const) {
    for (const expense of side.expenses) {
      const description = expense.description?.trim()
      if (!description) continue
      const key = description.toLowerCase()
      const entry = descriptions.get(key) ?? { description, difference: 0 }
      entry.difference += sign * convert(expense.amount, expense.currency)
      descriptions.set(key, entry)
    }
  }
  return [...descriptions.values()]
    .filter(({ difference }) => Math.sign(difference) === Math.sign(change.difference))
    .sort((a, b) => Math.abs(b.difference) - Math.abs(a.difference))[0]
}

export function compareMonthlySpending(
  current: DashboardExpenseRow[],
  previous: DashboardExpenseRow[],
  convert: (amount: number, currency: string) => number,
): SpendingChange[] {
  const categories = new Map<string, SpendingChange>()
  for (const [period, expenses] of [
    ['current', current],
    ['previous', previous],
  ] as const) {
    for (const expense of expenses) {
      let change = categories.get(expense.category_id)
      if (!change) {
        change = {
          id: expense.category_id,
          label: expense.category_name,
          current: { total: 0, expenses: [] },
          previous: { total: 0, expenses: [] },
          difference: 0,
        }
        categories.set(expense.category_id, change)
      }
      change[period].expenses.push(expense)
      change[period].total += convert(expense.amount, expense.currency)
    }
  }
  return [...categories.values()]
    .map((change) => ({ ...change, difference: change.current.total - change.previous.total }))
    .filter((change) => change.difference !== 0)
    .sort(
      (a, b) => Math.abs(b.difference) - Math.abs(a.difference) || a.label.localeCompare(b.label),
    )
    .slice(0, 3)
    .map((change) => ({ ...change, driver: spendingDriver(change, convert) }))
}

export function comparableExpenses(rows: DashboardExpenseRow[], throughDay: number | null) {
  return throughDay === null ? rows : rows.filter((row) => Number(row.date.slice(8)) <= throughDay)
}

export function summarizeMonthlyActivity(
  rows: DashboardExpenseRow[],
  days: number,
  convert: (amount: number, currency: string) => number,
) {
  const dates = new Map<string, number>()
  for (const row of rows) {
    dates.set(row.date, (dates.get(row.date) ?? 0) + convert(row.amount, row.currency))
  }
  let biggest: { date: string; amount: number } | null = null
  for (const [date, amount] of dates) {
    if (amount > (biggest?.amount ?? 0)) biggest = { date, amount }
  }
  return { daysWithoutExpenses: Math.max(0, days - dates.size), biggest }
}
