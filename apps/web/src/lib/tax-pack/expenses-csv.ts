import { escapeCSVText } from '../export'
import type { TaxPackContents } from './contents'

// Without this mark, Excel garbles every script but Latin.
const BYTE_ORDER_MARK = '\uFEFF'

export function formatExpensesCsv(pack: TaxPackContents): string {
  const header = [
    'Date',
    'Description',
    'Category',
    'Source',
    'Tags',
    'Amount',
    'Currency',
    'Rate',
    'Rate date',
    `Amount in ${pack.homeCurrency}`,
    'Receipts',
    'Note',
  ]
  const rows = pack.expenses.map((expense) => [
    expense.date,
    escapeCSVText(expense.description),
    escapeCSVText(expense.category),
    expense.source,
    escapeCSVText(expense.tags),
    (expense.amount / 100).toFixed(2),
    expense.currency,
    expense.rate ? String(expense.rate.rate) : '',
    expense.rate?.date ?? '',
    expense.homeAmount === null ? '' : (expense.homeAmount / 100).toFixed(2),
    escapeCSVText(expense.files.join('; ')),
    escapeCSVText(expense.notes.join('; ')),
  ])
  return BYTE_ORDER_MARK + [header, ...rows].map((row) => row.join(',')).join('\n')
}
