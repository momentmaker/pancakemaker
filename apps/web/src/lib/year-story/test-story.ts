import type { YearExpense } from '../year-comparison.js'

let count = 0

export function storyExpense(date: string, changes: Partial<YearExpense> = {}): YearExpense {
  return {
    id: `expense-${count++}`,
    date,
    amount: 1000,
    currency: 'USD',
    description: `Shop ${count}`,
    category_id: 'travel',
    category_name: 'Travel',
    category_color: '#60a5fa',
    route_type: 'personal',
    ...changes,
  }
}

/** One expense on the 5th of each month, each with a name of its own. */
export const eachMonth = (
  year: string,
  months = 12,
  changes: Partial<YearExpense> = {},
): YearExpense[] =>
  Array.from({ length: months }, (_, index) =>
    storyExpense(`${year}-${String(index + 1).padStart(2, '0')}-05`, changes),
  )
