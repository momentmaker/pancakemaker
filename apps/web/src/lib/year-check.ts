import { NO_RECEIPT_TAG, NOT_DUPLICATE_TAG } from '@pancakemaker/ledger/answer-tags'
import type { TaxExpense } from '@pancakemaker/ledger/tax-expenses'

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
}

export const hasTag = ({ tags }: Pick<TaxExpense, 'tags'>, tag: string): boolean =>
  ` ${tags} `.includes(` +${tag} `)

const seriesOf = ({ id, source_expense_id }: TaxExpense): string => source_expense_id ?? id

const daysBetween = (a: TaxExpense, b: TaxExpense): number =>
  (Date.parse(b.date) - Date.parse(a.date)) / DAY_MS

const hasReceipt = ({ receipts }: TaxExpense): boolean => receipts.length > 0

// Two with a receipt each are two purchases.
const areAlike = (earlier: TaxExpense, later: TaxExpense): boolean =>
  seriesOf(earlier) !== seriesOf(later) && !(hasReceipt(earlier) && hasReceipt(later))

/** Pairs each expense with the last one before it that it is like. */
function findDuplicates(expenses: TaxExpense[]): PossibleDuplicate[] {
  const duplicates: PossibleDuplicate[] = []
  const near = new Map<string, TaxExpense[]>()
  for (const later of expenses) {
    const amount = `${later.currency} ${later.amount}`
    const before = (near.get(amount) ?? []).filter(
      (earlier) => daysBetween(earlier, later) <= NEAR_DAYS,
    )
    const earlier = [...before].reverse().find((other) => areAlike(other, later))
    if (earlier && !hasTag(later, NOT_DUPLICATE_TAG)) duplicates.push({ earlier, later })
    near.set(amount, [...before, later])
  }
  return duplicates
}

/** The expenses of a year, oldest first, sorted into what is still open. */
export function checkYear(
  expenses: TaxExpense[],
  convert: (amount: number, currency: string) => number,
): YearCheck {
  // One without a rate counts as nothing, so it comes last.
  const costOf = ({ amount, currency }: TaxExpense): number => convert(amount, currency)
  return {
    withoutReceipt: expenses
      .filter((expense) => !hasReceipt(expense) && !hasTag(expense, NO_RECEIPT_TAG))
      .sort((a, b) => costOf(b) - costOf(a)),
    duplicates: findDuplicates(expenses),
    unnamed: expenses.filter(({ description }) => description.trim() === ''),
  }
}

/** Without the receipts to review, those and the missing ones can't be checked. */
export function countStepsLeft(check: YearCheck, receiptsToReview: number | null): number {
  const ofReceipts =
    receiptsToReview === null ? [] : [receiptsToReview, check.withoutReceipt.length]
  return [...ofReceipts, check.duplicates.length, check.unnamed.length].filter((count) => count > 0)
    .length
}
