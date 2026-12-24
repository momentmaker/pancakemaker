import { NO_RECEIPT_TAG } from '@pancakemaker/ledger/answer-tags'
import type { ExportRange } from '@pancakemaker/ledger/queries'
import type { TaxExpense } from '@pancakemaker/ledger/tax-expenses'
import { hasTag } from '../year-check'
import { findRate, type DailyRates, type DayRate } from './daily-rates'
import { packFileName, receiptPath } from './file-names'

export type PackNote = 'No receipt' | 'No receipt exists' | 'Receipt not included' | 'No rate'

export interface PackExpense {
  date: string
  description: string
  /** The description, or the vendor on a receipt, or the category. */
  title: string
  category: string
  source: 'Business' | 'Personal +deductible'
  tags: string
  amount: number
  currency: string
  /** Null when there is no rate. */
  homeAmount: number | null
  /** Null in the home currency too. */
  rate: DayRate | null
  files: string[]
  notes: PackNote[]
}

export interface PackTotals {
  count: number
  home: number
  unconverted: { currency: string; amount: number }[]
}

export interface PackGroup extends PackTotals {
  name: string
}

export interface TaxPackContents {
  fileName: string
  period: { from: string; to: string }
  madeOn: string
  homeCurrency: string
  expenses: PackExpense[]
  files: { path: string; receiptId: string }[]
  totals: PackTotals
  categories: PackGroup[]
  /** Named YYYY-MM. */
  months: PackGroup[]
  counts: {
    converted: number
    withoutReceipt: number
    /** The person said that there is none. */
    noReceiptExists: number
    missingFiles: number
    withoutRate: number
  }
}

export interface TaxPackInput {
  /** Oldest first. */
  expenses: TaxExpense[]
  range: ExportRange
  homeCurrency: string
  rates: DailyRates
  missingFiles: ReadonlySet<string>
  today: string
}

// Dates and currency codes from a backup or another device could hold any text.
const plain = (text: string): string => text.replace(/[^\w-]/g, '').slice(0, 10)

function addUp(expenses: PackExpense[]): PackTotals {
  let home = 0
  const unconverted = new Map<string, number>()
  for (const { homeAmount, currency, amount } of expenses) {
    if (homeAmount === null) unconverted.set(currency, (unconverted.get(currency) ?? 0) + amount)
    else home += homeAmount
  }
  return {
    count: expenses.length,
    home,
    unconverted: [...unconverted]
      .map(([currency, amount]) => ({ currency, amount }))
      .sort((a, b) => a.currency.localeCompare(b.currency)),
  }
}

function groupBy(expenses: PackExpense[], nameOf: (expense: PackExpense) => string): PackGroup[] {
  const groups = new Map<string, PackExpense[]>()
  for (const expense of expenses) {
    const name = nameOf(expense)
    groups.set(name, [...(groups.get(name) ?? []), expense])
  }
  return [...groups]
    .map(([name, members]) => ({ name, ...addUp(members) }))
    .sort((a, b) => a.name.localeCompare(b.name))
}

function coveredPeriod(
  expenses: PackExpense[],
  { range, today }: TaxPackInput,
): { from: string; to: string } {
  const last = expenses[expenses.length - 1]?.date ?? today
  return {
    from: range.from || (expenses[0]?.date ?? today),
    to: range.to || (last > today ? last : today),
  }
}

export function describeTaxPack(input: TaxPackInput): TaxPackContents {
  const { rates, missingFiles, today } = input
  const homeCurrency = plain(input.homeCurrency)
  const taken = new Set<string>()
  const files: TaxPackContents['files'] = []

  const expenses = input.expenses.map((expense): PackExpense => {
    const { amount, category, receipts } = expense
    const date = plain(expense.date)
    const currency = plain(expense.currency)
    const title =
      expense.description.trim() || receipts.find(({ vendor }) => vendor)?.vendor || category
    const isHome = currency === homeCurrency
    const rate = isHome ? null : findRate(rates, currency, date, today)
    const converted = rate && Math.round(amount / rate.rate)
    const homeAmount = isHome ? amount : converted

    const included = receipts.filter(({ id }) => !missingFiles.has(id))
    const paths = included.map(({ id, content_type: contentType }) => {
      const path = receiptPath(
        { category, date, title, amount, currency, contentType },
        homeCurrency,
        taken,
      )
      files.push({ path, receiptId: id })
      return path
    })

    const notes: PackNote[] = []
    if (receipts.length === 0) {
      notes.push(hasTag(expense, NO_RECEIPT_TAG) ? 'No receipt exists' : 'No receipt')
    }
    if (included.length < receipts.length) notes.push('Receipt not included')
    if (homeAmount === null) notes.push('No rate')

    return {
      date,
      description: expense.description,
      title,
      category,
      source: expense.route_type === 'business' ? 'Business' : 'Personal +deductible',
      tags: expense.tags,
      amount,
      currency,
      homeAmount,
      rate,
      files: paths,
      notes,
    }
  })

  const period = coveredPeriod(expenses, input)
  const listed = input.expenses.reduce((total, { receipts }) => total + receipts.length, 0)
  const countNote = (note: PackNote): number =>
    expenses.filter(({ notes }) => notes.includes(note)).length
  return {
    fileName: packFileName(period),
    period,
    madeOn: today,
    homeCurrency,
    expenses,
    files,
    totals: addUp(expenses),
    categories: groupBy(expenses, ({ category }) => category).sort((a, b) => b.home - a.home),
    months: groupBy(expenses, ({ date }) => date.slice(0, 7)),
    counts: {
      converted: expenses.filter(({ rate }) => rate !== null).length,
      withoutReceipt: countNote('No receipt'),
      noReceiptExists: countNote('No receipt exists'),
      missingFiles: listed - files.length,
      withoutRate: countNote('No rate'),
    },
  }
}
