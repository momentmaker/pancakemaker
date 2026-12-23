import { formatCurrency } from './format.js'

export const buyAgainChoices = ['yes', 'maybe', 'no'] as const
export type BuyAgain = (typeof buyAgainChoices)[number]

export const buyAgainLabels: Record<BuyAgain, string> = {
  yes: 'Yes',
  maybe: 'Maybe',
  no: 'No',
}

export interface ExpenseReview {
  buy_again: BuyAgain | null
  planned_uses: number | null
  actual_uses: number | null
}

export function parseUseCount(value: string, minimum: number): number | null {
  if (!/^\d+$/.test(value)) return null
  const count = Number(value)
  return Number.isSafeInteger(count) && count >= minimum ? count : null
}

export function formatCostPerUse(amount: number, currency: string, uses: number): string {
  return `${formatCurrency(amount / uses, currency)} per use`
}

export interface ExpenseReviewSummary {
  groups: Record<BuyAgain, { amount: number; count: number }>
  total: number
  reviewed: number
  count: number
}

export function summarizeExpenseReviews(
  expenses: readonly { amount: number; currency: string; buy_again: BuyAgain | null }[],
  convert: (amount: number, currency: string) => number,
): ExpenseReviewSummary {
  const groups = {
    yes: { amount: 0, count: 0 },
    maybe: { amount: 0, count: 0 },
    no: { amount: 0, count: 0 },
  }
  let total = 0
  let reviewed = 0
  let count = 0
  for (const expense of expenses) {
    if (expense.amount <= 0) continue
    const amount = convert(expense.amount, expense.currency)
    total += amount
    if (expense.buy_again) {
      const group = groups[expense.buy_again]
      group.count += 1
      group.amount += amount
      reviewed += amount
      count += 1
    }
  }
  return { groups, total, reviewed, count }
}
