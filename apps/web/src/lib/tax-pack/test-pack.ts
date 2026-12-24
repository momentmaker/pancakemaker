import type { TaxExpense, TaxReceipt } from '@pancakemaker/ledger/tax-expenses'
import { describeTaxPack, type TaxPackContents, type TaxPackInput } from './contents.js'

export function testReceipt(id: string, change: Partial<TaxReceipt> = {}): TaxReceipt {
  return { id, content_type: 'application/pdf', byte_size: 1200, vendor: null, ...change }
}

export function testExpense(change: Partial<TaxExpense> = {}): TaxExpense {
  const id = crypto.randomUUID()
  return {
    id,
    source_expense_id: null,
    key: id,
    date: '2026-03-02',
    amount: 4550,
    currency: 'USD',
    category: 'Meals',
    route_type: 'business',
    description: 'Corner Cafe',
    tags: '',
    receipts: [],
    ...change,
  }
}

export function testPack(
  expenses: TaxExpense[],
  change: Partial<TaxPackInput> = {},
): TaxPackContents {
  return describeTaxPack({
    expenses,
    range: { from: '2026-01-01', to: '2026-12-31' },
    homeCurrency: 'USD',
    rates: [
      ['2026-06-01', { JPY: 143.27, EUR: 0.88031 }],
      ['2026-03-02', { JPY: 157.45, EUR: 0.85485 }],
    ],
    missingFiles: new Set(),
    today: '2027-01-15',
    ...change,
  })
}
