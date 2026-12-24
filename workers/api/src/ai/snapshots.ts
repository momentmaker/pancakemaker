import { EXPENSE_KEY_SQL } from '@pancakemaker/ledger/expense-key'
import type { Database } from '@pancakemaker/ledger/interface'
import { getTagsForExpenses } from '@pancakemaker/ledger/lenses'
import type { ExpenseRow } from '@pancakemaker/ledger/queries'
import { getExpenseReceipts, getReceipt, type ScanStatus } from '@pancakemaker/ledger/receipts'
import { recurrenceDayOf } from '@pancakemaker/ledger/recurring-generator'
import { findExpenseByKey, LIVE_EXPENSES, toDecimal, unclearFields } from './reads.js'

export interface SeriesSnapshot {
  day: number
  last_charge: string | null // a date, once it was stopped
}

export interface ExpenseSnapshot {
  date: string
  amount: number // cents
  currency: string
  description: string | null
  category_id: string
  category: string
  panel_id: string
  panel: string
  route: 'personal' | 'business'
  tags: string[]
  receipts: string[]
  series?: SeriesSnapshot // only in a change to the series that this expense starts
}

export interface CategorySnapshot {
  name: string
  color: string
  route: 'personal' | 'business'
}

export interface ReceiptSnapshot {
  expense_key: string | null // in the tray when null or its expense is gone
  expense_id: string | null
  expense: string | null // its description at the time
  vendor: string | null
  date: string | null
  total: number | null // cents
  currency: string | null
  scan_status: ScanStatus
  unclear: string[] // details the scan wasn't sure of
}

export type Change =
  | { table: 'expenses'; id: string; before: ExpenseSnapshot | null; after: ExpenseSnapshot | null }
  | { table: 'categories'; id: string; before: null; after: CategorySnapshot }
  | { table: 'receipts'; id: string; before: ReceiptSnapshot | null; after: ReceiptSnapshot | null }

export const isSeriesChange = ({ table, after }: Change): boolean =>
  table === 'expenses' && after?.series !== undefined

/** What a change is compared by: a series and the values of its first charge change separately. */
export const changeKey = (id: string, isOfSeries: boolean): string =>
  isOfSeries ? `${id} series` : id

export const RECORD_TYPES = {
  expenses: 'expense',
  categories: 'category',
  receipts: 'receipt',
} as const

export type RecordType = (typeof RECORD_TYPES)[Change['table']]

export async function readExpense(db: Database, id: string): Promise<ExpenseSnapshot | null> {
  const [row] = await db.query<
    Omit<ExpenseSnapshot, 'tags' | 'receipts'> & { expense_key: string }
  >(
    `SELECT e.date, e.amount, e.currency, e.description,
            c.id AS category_id, c.name AS category, p.id AS panel_id, p.name AS panel,
            r.type AS route, ${EXPENSE_KEY_SQL} AS expense_key
     ${LIVE_EXPENSES}
     WHERE e.id = ? AND e.deleted_at IS NULL`,
    [id],
  )
  if (!row) return null
  const { expense_key, ...values } = row
  const tags = await getTagsForExpenses(db, [id])
  const receipts = await getExpenseReceipts(db, expense_key)
  return {
    ...values,
    tags: tags.get(id) ?? [],
    receipts: receipts.map((receipt) => receipt.id),
  }
}

/** The expense that starts a series, with how the series repeats. */
export async function readSeries(db: Database, id: string): Promise<ExpenseSnapshot | null> {
  const first = await readExpense(db, id)
  if (!first) return null
  const [row] = await db.query<Pick<ExpenseRow, 'recurrence_day' | 'date' | 'recurrence_end_date'>>(
    'SELECT recurrence_day, date, recurrence_end_date FROM expenses WHERE id = ?',
    [id],
  )
  return { ...first, series: { day: recurrenceDayOf(row), last_charge: row.recurrence_end_date } }
}

export async function readCategory(db: Database, id: string): Promise<CategorySnapshot | null> {
  const [row] = await db.query<CategorySnapshot>(
    `SELECT c.name, c.color, r.type AS route
     FROM categories c JOIN routes r ON r.id = c.route_id WHERE c.id = ?`,
    [id],
  )
  return row ?? null
}

/** Null for a removed receipt. */
export async function readReceipt(db: Database, id: string): Promise<ReceiptSnapshot | null> {
  const receipt = await getReceipt(db, id)
  if (!receipt || receipt.deleted_at !== null) return null
  const { expense_key, vendor, receipt_date: date, total, currency, scan_status } = receipt
  const expense = await findExpenseByKey(db, expense_key)
  return {
    expense_key,
    expense_id: expense?.id ?? null,
    expense: expense?.description ?? null,
    vendor,
    date,
    total,
    currency,
    scan_status,
    unclear: unclearFields(receipt.unclear),
  }
}

const COMPARED_VALUES = [
  'date',
  'amount',
  'currency',
  'description',
  'category_id',
  'panel_id',
  'route',
] as const

const isSameList = (a: string[], b: string[]): boolean =>
  a.length === b.length && a.every((value, index) => value === b[index])

// The category and panel names are left out, because either can be renamed. So is the series, which
// changes separately.
export function isSameExpense(a: ExpenseSnapshot, b: ExpenseSnapshot): boolean {
  return (
    COMPARED_VALUES.every((field) => a[field] === b[field]) &&
    isSameList([...a.tags].sort(), [...b.tags].sort()) &&
    isSameList(a.receipts, b.receipts)
  )
}

const COMPARED_RECEIPT_VALUES = ['expense_key', 'vendor', 'date', 'total', 'currency'] as const

// scan_status and unclear are left out, because the app sets them by itself after a scan.
export function isSameReceipt(a: ReceiptSnapshot, b: ReceiptSnapshot): boolean {
  return COMPARED_RECEIPT_VALUES.every((field) => a[field] === b[field])
}

export const hasSameScan = (a: ReceiptSnapshot, b: ReceiptSnapshot): boolean =>
  a.scan_status === b.scan_status && isSameList(a.unclear, b.unclear)

export interface ChangeView {
  type: RecordType
  kind: 'added' | 'changed' | 'deleted'
  id: string | null // null for an addition in a preview, whose ID isn't final
  // Of the expense, also for a receipt. Null in a preview and the activity, for a deleted expense
  // and for a category.
  version: string | null
  before: Record<string, unknown> | null
  after: Record<string, unknown> | null
}

type Fields = Record<string, unknown>

function shownFields(snapshot: ExpenseSnapshot | CategorySnapshot | ReceiptSnapshot): Fields {
  if ('amount' in snapshot) {
    const { series, ...values } = snapshot
    const repeats = series && { repeats_on_day: series.day, last_charge: series.last_charge }
    return { ...values, amount: toDecimal(snapshot.amount), ...repeats }
  }
  if ('color' in snapshot) return { ...snapshot }
  const { expense_id, expense, vendor, date, total, currency } = snapshot
  const shownTotal = total === null ? null : toDecimal(total)
  return { expense_id, expense, vendor, date, total: shownTotal, currency }
}

function onlyDifferences(before: Fields, after: Fields): { before: Fields; after: Fields } {
  const differs = ([field]: [string, unknown]): boolean =>
    JSON.stringify(before[field]) !== JSON.stringify(after[field])
  return {
    before: Object.fromEntries(Object.entries(before).filter(differs)),
    after: Object.fromEntries(Object.entries(after).filter(differs)),
  }
}

function withoutNoReceipts(fields: Fields | null): Fields | null {
  if (!Array.isArray(fields?.receipts) || fields.receipts.length > 0) return fields
  const { receipts: _none, ...rest } = fields
  return rest
}

/** A change with every field of the record before and after it. */
export function fullChangeView(change: Change, version: string | null = null): ChangeView {
  const before = change.before && shownFields(change.before)
  const after = change.after && shownFields(change.after)
  const kind = before && after ? 'changed' : after ? 'added' : 'deleted'
  return { type: RECORD_TYPES[change.table], kind, id: change.id, version, before, after }
}

/** A change as an AI sees it: for a changed record, only the fields that differ. */
export function changeView(change: Change, version: string | null = null): ChangeView {
  const full = fullChangeView(change, version)
  const { before, after } = full
  if (before && after) return { ...full, ...onlyDifferences(before, after) }
  return { ...full, before: withoutNoReceipts(before), after: withoutNoReceipts(after) }
}
