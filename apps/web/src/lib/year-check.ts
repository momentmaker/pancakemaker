import type { TaxExpense } from '@pancakemaker/ledger/tax-expenses'

export const NO_RECEIPT_TAG = 'no-receipt'
export const NOT_DUPLICATE_TAG = 'not-duplicate'

const NEAR_DAYS = 5
const DAY_MS = 24 * 60 * 60 * 1000

export interface PossibleDuplicate {
  earlier: TaxExpense
  later: TaxExpense
}

/** What is left to do before the taxes of a year. */
export interface YearCheck {
  withoutReceipt: TaxExpense[]
  duplicates: PossibleDuplicate[]
  unnamed: TaxExpense[]
  withoutRate: TaxExpense[]
}

export interface YearCheckOptions {
  convert: (amount: number, currency: string) => number
  canConvert: (currency: string) => boolean
  /** The keys of expenses with a receipt that this device hasn't uploaded yet. */
  uploading: ReadonlySet<string>
}

export const hasTag = ({ tags }: Pick<TaxExpense, 'tags'>, tag: string): boolean =>
  ` ${tags} `.includes(` +${tag} `)

const seriesOf = ({ id, source_expense_id }: TaxExpense): string => source_expense_id ?? id

const daysBetween = (a: TaxExpense, b: TaxExpense): number =>
  (Date.parse(b.date) - Date.parse(a.date)) / DAY_MS

/** The expenses of a year, oldest first, sorted into what is still open. */
export function checkYear(
  expenses: TaxExpense[],
  { convert, canConvert, uploading }: YearCheckOptions,
): YearCheck {
  const hasReceipt = ({ receipts, key }: TaxExpense): boolean =>
    receipts.length > 0 || uploading.has(key)
  // One without a rate counts as nothing, so it comes last.
  const costOf = ({ amount, currency }: TaxExpense): number => convert(amount, currency)

  // Two with a receipt each are two purchases.
  const areAlike = (earlier: TaxExpense, later: TaxExpense): boolean =>
    daysBetween(earlier, later) <= NEAR_DAYS &&
    seriesOf(earlier) !== seriesOf(later) &&
    !(hasReceipt(earlier) && hasReceipt(later)) &&
    !hasTag(later, NOT_DUPLICATE_TAG)

  const lastOfAmount = new Map<string, TaxExpense>()
  const duplicates: PossibleDuplicate[] = []
  for (const later of expenses) {
    const amount = `${later.currency} ${later.amount}`
    const earlier = lastOfAmount.get(amount)
    if (earlier && areAlike(earlier, later)) duplicates.push({ earlier, later })
    lastOfAmount.set(amount, later)
  }

  return {
    withoutReceipt: expenses
      .filter((expense) => !hasReceipt(expense) && !hasTag(expense, NO_RECEIPT_TAG))
      .sort((a, b) => costOf(b) - costOf(a)),
    duplicates,
    unnamed: expenses.filter(({ description }) => description.trim() === ''),
    withoutRate: expenses.filter(({ currency }) => !canConvert(currency)),
  }
}

/** Without the receipts to review, those and the missing ones can't be checked. */
export function countStepsLeft(check: YearCheck, receiptsToReview: number | null): number {
  const ofReceipts =
    receiptsToReview === null ? [] : [receiptsToReview, check.withoutReceipt.length]
  const others = [check.duplicates, check.unnamed, check.withoutRate].map(({ length }) => length)
  return [...ofReceipts, ...others].filter((count) => count > 0).length
}
