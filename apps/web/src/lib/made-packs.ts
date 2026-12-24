import { localDateString } from '@pancakemaker/ledger/month'
import type { TaxExpense } from '@pancakemaker/ledger/tax-expenses'

/** The last Tax Pack of a year that was saved on this device. */
export interface MadePack {
  madeOn: string
  /** A fingerprint of each expense in it, by ID. */
  expenses: Record<string, string>
}

const storageKey = (userId: string, year: string): string =>
  `pancakemaker_tax_pack:${userId}:${year}`

// FNV-1a. A whole year has to fit into the small storage of a browser.
function hash(text: string): string {
  let value = 0x811c9dc5
  for (let index = 0; index < text.length; index++) {
    value = Math.imul(value ^ text.charCodeAt(index), 0x01000193)
  }
  return (value >>> 0).toString(36)
}

const fingerprintOf = (expense: TaxExpense): string =>
  hash(
    JSON.stringify([
      expense.date,
      expense.amount,
      expense.currency,
      expense.category,
      expense.route_type,
      expense.description,
      expense.tags,
      expense.receipts.map(({ id }) => id).sort(),
    ]),
  )

const fingerprints = (expenses: TaxExpense[]): Record<string, string> =>
  Object.fromEntries(expenses.map((expense) => [expense.id, fingerprintOf(expense)]))

/** Remembers a pack that was saved, if it is for a whole year. */
export function rememberPack(
  userId: string,
  period: { from: string; to: string },
  expenses: TaxExpense[],
): void {
  const year = period.from.slice(0, 4)
  if (period.from !== `${year}-01-01` || period.to !== `${year}-12-31`) return
  const made: MadePack = { madeOn: localDateString(), expenses: fingerprints(expenses) }
  try {
    localStorage.setItem(storageKey(userId, year), JSON.stringify(made))
  } catch (error) {
    console.error('Couldn’t remember the Tax Pack', error)
  }
}

export function getMadePack(userId: string, year: string): MadePack | null {
  try {
    return JSON.parse(localStorage.getItem(storageKey(userId, year)) ?? 'null') as MadePack | null
  } catch {
    return null
  }
}

/** How many expenses were added, changed or removed since the pack was made. */
export function countChanges(made: MadePack, expenses: TaxExpense[]): number {
  const now = fingerprints(expenses)
  const ids = new Set([...Object.keys(made.expenses), ...Object.keys(now)])
  return [...ids].filter((id) => made.expenses[id] !== now[id]).length
}
