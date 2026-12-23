import type { ExpectedReceipt } from '../sync/ai-api.js'
import { formatAmount, formatDate } from './ai-values.js'

const MAX_OPTION_NAME = 60
const DIRECTION_CONTROLS = /[\u202a-\u202e\u2066-\u2069]/g

const lookOf = ({ expense, file_name: fileName }: ExpectedReceipt): string =>
  JSON.stringify([
    expense?.date,
    expense?.amount,
    expense?.currency,
    expense?.description,
    fileName,
  ])

/** The IDs of those whose date, amount, name and file name don’t tell them apart. */
export function findLookalikes(waiting: ExpectedReceipt[]): Set<string> {
  const looks = waiting.map(lookOf)
  const isRepeated = (look: string): boolean => looks.indexOf(look) !== looks.lastIndexOf(look)
  return new Set(waiting.filter((_, index) => isRepeated(looks[index])).map(({ id }) => id))
}

/** Whether to show what the AI read on the receipt, because the expense alone says too little. */
export const needsReading = (receipt: ExpectedReceipt, lookalikes: Set<string>): boolean =>
  !receipt.expense?.description || lookalikes.has(receipt.id)

function shorten(text: string): string {
  const characters = [...text]
  if (characters.length <= MAX_OPTION_NAME) return text
  return `${characters.slice(0, MAX_OPTION_NAME - 1).join('')}…`
}

// An <option> can't hold a <bdi>. These two characters do the same.
const isolate = (text: string): string =>
  `\u2068${shorten(text.replace(DIRECTION_CONTROLS, ''))}\u2069`

function readingText({ vendor, date, total, currency }: ExpectedReceipt): string | null {
  const read = [
    vendor && isolate(vendor),
    date && formatDate(date),
    total && formatAmount({ amount: total, currency }),
  ].filter(Boolean)
  return read.length > 0 ? `receipt: ${read.join(', ')}` : null
}

function expenseTexts({ expense }: ExpectedReceipt): string[] {
  if (!expense) return ['Deleted expense']
  const name = expense.description
    ? isolate(expense.description)
    : `no description, ${isolate(expense.category)}`
  return [formatDate(expense.date), formatAmount(expense), name]
}

export function optionText(receipt: ExpectedReceipt, withReading: boolean): string {
  return [...expenseTexts(receipt), withReading && readingText(receipt), isolate(receipt.file_name)]
    .filter(Boolean)
    .join(' · ')
}
