import { describe, expect, it } from 'vitest'
import type { TaxExpense } from '@pancakemaker/ledger/tax-expenses'
import { testExpense, testReceipt } from './tax-pack/test-pack.js'
import { checkYear, type YearCheck } from './year-check.js'

const RECEIPT = testReceipt('receipt')

const expense = (changes: Partial<TaxExpense> = {}): TaxExpense =>
  testExpense({ date: '2026-03-05', amount: 1000, ...changes })

const RATES = {
  convert: (amount: number, currency: string): number =>
    currency === 'JPY' ? amount / 150 : currency === 'XYZ' ? 0 : amount,
  canConvert: (currency: string): boolean => currency !== 'XYZ',
}

const check = (expenses: TaxExpense[], uploading: string[] = []): YearCheck =>
  checkYear(expenses, { ...RATES, uploading: new Set(uploading) })

const pairs = (expenses: TaxExpense[]): [string, string][] =>
  check(expenses).duplicates.map(({ earlier, later }) => [earlier.id, later.id])

describe('expenses without a receipt', () => {
  const missing = (expenses: TaxExpense[], uploading?: string[]): string[] =>
    check(expenses, uploading).withoutReceipt.map(({ id }) => id)

  it('lists them by what they cost, and those without a rate last', () => {
    const [yen, unknown, small, large] = [
      expense({ amount: 300000, currency: 'JPY' }),
      expense({ amount: 999999, currency: 'XYZ' }),
      expense({ amount: 500 }),
      expense({ amount: 5000 }),
    ]
    expect(missing([yen, unknown, small, large])).toEqual([large.id, yen.id, small.id, unknown.id])
  })

  it.each([
    ['has a receipt', { receipts: [RECEIPT] }],
    ['is known to have none', { tags: '+client +no-receipt' }],
  ])('leaves out one that %s', (_what, changes) => {
    expect(missing([expense(changes)])).toEqual([])
  })

  it('leaves out one whose receipt is still uploading', () => {
    const waiting = expense({ key: 'series:2026-03-05' })
    expect(missing([waiting], ['series:2026-03-05'])).toEqual([])
  })

  it('doesn’t mistake another tag for the answer', () => {
    expect(missing([expense({ tags: '+no-receipts' })])).toHaveLength(1)
  })
})

describe('possible duplicates', () => {
  const two = (changes: Partial<TaxExpense>): [TaxExpense, TaxExpense] => [
    expense(),
    expense({ date: '2026-03-10', ...changes }),
  ]

  it('pairs two with the same amount within five days, whatever their names', () => {
    const [a, b] = two({ description: 'hotel' })
    expect(pairs([a, b])).toEqual([[a.id, b.id]])
  })

  it.each([
    ['are six days apart', { date: '2026-03-11' }],
    ['differ in the amount', { amount: 1001 }],
    ['differ in the currency', { currency: 'CAD' }],
    ['are known to be two', { tags: '+not-duplicate' }],
  ])('doesn’t pair two that %s', (_what, changes) => {
    expect(pairs(two(changes))).toEqual([])
  })

  it('pairs two when only one of them has a receipt, but not when both do', () => {
    const [a, b] = two({ receipts: [RECEIPT] })
    expect(pairs([a, b])).toHaveLength(1)
    expect(pairs([{ ...a, receipts: [RECEIPT] }, b])).toEqual([])
  })

  it('counts a receipt that is still uploading', () => {
    const [a, b] = two({ receipts: [RECEIPT] })
    expect(check([a, b], [a.key]).duplicates).toEqual([])
  })

  it('takes the answer only from the later one', () => {
    const [a, b] = two({})
    expect(pairs([{ ...a, tags: '+not-duplicate' }, b])).toHaveLength(1)
  })

  it('pairs each of three with the next, and settles them one by one', () => {
    const [a, b, c] = [expense(), expense({ date: '2026-03-06' }), expense({ date: '2026-03-07' })]
    expect(pairs([a, b, c])).toEqual([
      [a.id, b.id],
      [b.id, c.id],
    ])
    expect(pairs([a, { ...b, tags: '+not-duplicate' }, c])).toEqual([[b.id, c.id]])
  })

  it('never pairs charges of one series', () => {
    const [first, copy] = two({})
    expect(pairs([first, { ...copy, source_expense_id: first.id }])).toEqual([])
  })
})

it('lists expenses without a name', () => {
  const [empty, blank, named] = [
    expense({ description: '' }),
    expense({ description: '  ' }),
    expense(),
  ]
  expect(check([empty, blank, named]).unnamed).toEqual([empty, blank])
})

it('lists expenses in a currency without a rate', () => {
  const unknown = expense({ currency: 'XYZ' })
  expect(check([expense(), unknown]).withoutRate).toEqual([unknown])
})
