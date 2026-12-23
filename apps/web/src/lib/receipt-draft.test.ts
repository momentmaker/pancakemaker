import type { ReceiptScan } from '@pancakemaker/shared'
import { describe, expect, it } from 'vitest'
import type { CategoryRow } from '@pancakemaker/ledger/queries'
import type { ReceiptRow } from '@pancakemaker/ledger/receipts'
import { splitTags } from '@pancakemaker/ledger/capture'
import {
  confirmedDetails,
  readScan,
  receiptDescription,
  suggestCategoryId,
  totalIn,
} from './receipt-draft.js'

const TODAY = '2026-12-22'
const SCAN: ReceiptScan = {
  vendor: 'Corner Cafe',
  date: '2026-12-20',
  total: '12.50',
  currency: 'USD',
  sales_tax: '1.02',
  description: 'Lunch',
  category: 'Business / Meals',
  unclear: [],
}
const ROW: ReceiptRow = {
  id: 'r1',
  expense_key: null,
  content_type: 'image/jpeg',
  byte_size: 1,
  vendor: 'Corner Cafe',
  receipt_date: '2026-12-20',
  total: 1250,
  currency: 'USD',
  sales_tax: 102,
  description: 'Lunch',
  category_hint: 'Business / Meals',
  unclear: '[]',
  scan_status: 'done',
  created_at: '2026-12-20',
  updated_at: '2026-12-20',
  deleted_at: null,
}
const category = (id: string, name: string, route_id: string): CategoryRow =>
  ({ id, name, route_id, color: '#fff', sort_order: 0 }) as CategoryRow
const CATEGORIES = [
  category('personal-meals', 'Meals', 'personal'),
  category('business-meals', 'Meals', 'business'),
  category('travel', 'Travel', 'business'),
]

describe('readScan', () => {
  it('reads exact cents and keeps clear fields clear', () => {
    expect(readScan(SCAN, TODAY)).toMatchObject({
      total: 1250,
      sales_tax: 102,
      receipt_date: '2026-12-20',
      unclear: '[]',
      scan_status: 'done',
    })
  })

  it.each([
    ['a comma decimal', { total: '12,50' }, 'total'],
    ['three decimals', { total: '12.505' }, 'total'],
    ['a zero total', { total: '0.00' }, 'total'],
    ['a refund', { total: '-12.50' }, 'total'],
    ['a missing total', { total: null }, 'total'],
    ['a date in the future', { date: '2027-01-05' }, 'date'],
    ['a date that does not exist', { date: '2026-02-30' }, 'date'],
    ['an unknown currency code', { currency: '$' }, 'currency'],
  ] as const)('empties and marks %s', (_name, change, field) => {
    // #when
    const details = readScan({ ...SCAN, ...change }, TODAY)

    // #then
    const column = field === 'date' ? 'receipt_date' : field
    expect(details[column]).toBeNull()
    expect(JSON.parse(details.unclear!)).toEqual([field])
  })

  it('keeps a value the model was unsure about, marked unclear', () => {
    // #when
    const details = readScan({ ...SCAN, unclear: ['total'] }, TODAY)

    // #then
    expect(details).toMatchObject({ total: 1250, unclear: '["total"]' })
  })

  it('does not mark an optional field that isn’t on the receipt', () => {
    expect(readScan({ ...SCAN, sales_tax: null }, TODAY).unclear).toBe('[]')
  })
})

describe('receiptDescription', () => {
  it('joins the vendor and description', () => {
    expect(receiptDescription(ROW)).toBe('Corner Cafe · Lunch')
  })

  it('does not let text on a receipt create a tag', () => {
    // #when
    const text = receiptDescription({ vendor: 'Studio +1 seat', description: '+Annual plan' })

    // #then
    expect(splitTags(text)).toEqual({ text: 'Studio 1 seat · Annual plan', tags: [] })
  })
})

describe('totalIn', () => {
  const YEN = { total: 120000, currency: 'JPY' }

  it('returns the exact total in the receipt’s own currency', () => {
    expect(totalIn(YEN, 'JPY', new Map())).toBe(120000)
  })

  it('estimates in another currency', () => {
    expect(totalIn(YEN, 'USD', new Map([['USD', 0.0065]]))).toBe(780)
  })

  it('returns nothing when there is no rate', () => {
    expect(totalIn(YEN, 'USD', new Map())).toBeNull()
  })
})

describe('suggestCategoryId', () => {
  const past = (category_id: string) => ({ description: 'Corner Cafe', category_id })

  it('prefers the vendor’s usual category', () => {
    expect(suggestCategoryId(ROW, CATEGORIES, 'business', [past('travel')])).toBe('travel')
  })

  it('uses the scan’s suggestion when the vendor’s history is mixed', () => {
    const history = [past('travel'), past('personal-meals')]
    expect(suggestCategoryId(ROW, CATEGORIES, 'business', history)).toBe('business-meals')
  })

  it('leaves the category empty when nothing fits', () => {
    const row = { ...ROW, category_hint: 'Business / Pets' }
    expect(suggestCategoryId(row, CATEGORIES, 'business', [past('deleted')])).toBe('')
  })
})

describe('confirmedDetails', () => {
  it('fills in what the scan couldn’t read', () => {
    // #given
    const row = { ...ROW, total: null, receipt_date: null, unclear: '["date","total"]' }

    // #when
    const details = confirmedDetails(row, { amount: 1400, currency: 'USD', date: '2026-12-19' })

    // #then
    expect(details).toEqual({ total: 1400, receipt_date: '2026-12-19', unclear: '[]' })
  })

  it('keeps a clear total when the saved amount differs', () => {
    expect(confirmedDetails(ROW, { amount: 9900, currency: 'USD', date: '2026-12-20' })).toEqual({})
  })

  it.each([
    ['clearly read', '["currency"]'],
    ['unsure', '["total","currency"]'],
  ])('keeps the %s total in an unknown currency that differs from the charge', (_name, unclear) => {
    // #given
    const row = { ...ROW, total: 120000, currency: null, unclear }

    // #when
    const details = confirmedDetails(row, { amount: 780, currency: 'USD', date: '2026-12-20' })

    // #then
    expect(details).toEqual({})
  })

  it('fills in only the currency when the total matches the charge', () => {
    // #given
    const row = { ...ROW, currency: null, unclear: '["total","currency"]' }

    // #when
    const details = confirmedDetails(row, { amount: 1250, currency: 'USD', date: '2026-12-20' })

    // #then
    expect(details).toEqual({ currency: 'USD', unclear: '[]' })
  })

  it('fills in both the total and currency when neither was read', () => {
    // #given
    const row = { ...ROW, total: null, currency: null, unclear: '["total","currency"]' }

    // #when
    const details = confirmedDetails(row, { amount: 780, currency: 'USD', date: '2026-12-20' })

    // #then
    expect(details).toEqual({ total: 780, currency: 'USD', unclear: '[]' })
  })

  it('clears an unclear currency that the saved expense confirms', () => {
    // #given
    const row = { ...ROW, unclear: '["currency"]' }

    // #when
    const details = confirmedDetails(row, { amount: 1250, currency: 'USD', date: '2026-12-20' })

    // #then
    expect(details).toEqual({ unclear: '[]' })
  })

  it('never writes a converted amount over a foreign total', () => {
    // #given
    const row = { ...ROW, total: 120000, currency: 'JPY', unclear: '["total"]' }

    // #then
    expect(confirmedDetails(row, { amount: 780, currency: 'USD', date: '2026-12-20' })).toEqual({})
  })
})
