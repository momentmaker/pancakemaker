import { RECEIPT_SCAN_FIELDS, type ReceiptScan, type ReceiptScanField } from '@pancakemaker/shared'
import type { CategoryRow } from '@pancakemaker/ledger/queries'
import type { VendorHistory } from '../db/receipt-matches'
import type { ReceiptChange, ReceiptRow } from '@pancakemaker/ledger/receipts'
import { formatCurrency } from '@pancakemaker/ledger/format'
import { isImportDate, parseCents } from '@pancakemaker/ledger/import-values'
import { inferCategoryId } from '@pancakemaker/ledger/usual'

export type Rates = ReadonlyMap<string, number>

const TEXT_LIMIT = 500
const ESSENTIAL: ReadonlySet<ReceiptScanField> = new Set(['date', 'total', 'currency'])

function readText(value: string | null): string | null {
  return value?.replace(/\s+/g, ' ').trim().slice(0, TEXT_LIMIT) || null
}

function readMoney(value: string | null, minimum: number): number | null {
  const cents = value === null ? null : parseCents(value.trim(), '.', null)
  return cents !== null && cents >= minimum ? cents : null
}

export function readScan(scan: ReceiptScan, today: string): ReceiptChange {
  const read = {
    vendor: readText(scan.vendor),
    date: scan.date && isImportDate(scan.date) && scan.date <= today ? scan.date : null,
    total: readMoney(scan.total, 1),
    currency: scan.currency && /^[A-Z]{3}$/.test(scan.currency) ? scan.currency : null,
    sales_tax: readMoney(scan.sales_tax, 0),
    description: readText(scan.description),
  }
  const unclear = RECEIPT_SCAN_FIELDS.filter(
    (field) =>
      scan.unclear.includes(field) ||
      (read[field] === null && (scan[field] !== null || ESSENTIAL.has(field))),
  )
  const { date, ...details } = read
  return {
    ...details,
    receipt_date: date,
    category_hint: readText(scan.category),
    unclear: JSON.stringify(unclear),
    scan_status: 'done',
  }
}

export function unclearFields(row: ReceiptRow): Set<ReceiptScanField> {
  return new Set(JSON.parse(row.unclear) as ReceiptScanField[])
}

// The form turns `+word` into a tag. Only the user should create tags.
export function receiptDescription(row: Pick<ReceiptRow, 'vendor' | 'description'>): string {
  return [row.vendor, row.description]
    .filter(Boolean)
    .join(' · ')
    .replace(/(^|\s)\++(?=\S)/g, '$1')
    .slice(0, TEXT_LIMIT)
}

/** Empty when nothing is known about the receipt. */
export function receiptSummary(
  row: Pick<ReceiptRow, 'vendor' | 'description' | 'total' | 'currency' | 'receipt_date'>,
): string {
  const total = row.total !== null && row.currency ? formatCurrency(row.total, row.currency) : null
  return [row.vendor ?? row.description, total, row.receipt_date].filter(Boolean).join(' · ')
}

export function totalIn(
  row: Pick<ReceiptRow, 'total' | 'currency'>,
  currency: string,
  rates: Rates,
): number | null {
  if (row.total === null || row.currency === null) return null
  if (row.currency === currency) return row.total
  const rate = rates.get(currency)
  return rate ? Math.round(row.total * rate) : null
}

export function categoryLabel(category: CategoryRow, businessRouteId: string): string {
  return `${category.route_id === businessRouteId ? 'Business' : 'Personal'} / ${category.name}`
}

export function suggestCategoryId(
  row: Pick<ReceiptRow, 'vendor' | 'category_hint'>,
  categories: CategoryRow[],
  businessRouteId: string,
  history: VendorHistory[],
): string {
  const usual = inferCategoryId(row.vendor ?? '', history)
  if (usual && categories.some((c) => c.id === usual)) return usual
  const hinted = categories.find((c) => categoryLabel(c, businessRouteId) === row.category_hint)
  return hinted?.id ?? ''
}

export function confirmedDetails(
  row: ReceiptRow,
  saved: { amount: number; currency: string; date: string },
): ReceiptChange {
  const unclear = unclearFields(row)
  const unclearBefore = unclear.size
  const change: ReceiptChange = {}
  if (row.receipt_date === null || unclear.has('date')) {
    change.receipt_date = saved.date
    unclear.delete('date')
  }
  if (row.currency === null) {
    // A different total is probably in the currency the scan couldn't read.
    if (row.total === null || row.total === saved.amount) {
      change.currency = saved.currency
      if (row.total === null) change.total = saved.amount
      unclear.delete('currency')
      unclear.delete('total')
    }
  } else if (row.currency === saved.currency) {
    unclear.delete('currency')
    if (row.total === null || unclear.has('total')) {
      change.total = saved.amount
      unclear.delete('total')
    }
  }
  if (Object.keys(change).length === 0 && unclear.size === unclearBefore) return change
  return { ...change, unclear: JSON.stringify([...unclear]) }
}
