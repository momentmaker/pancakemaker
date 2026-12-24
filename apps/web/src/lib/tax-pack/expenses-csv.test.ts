import Papa from 'papaparse'
import { describe, expect, it } from 'vitest'
import { formatExpensesCsv } from './expenses-csv.js'
import { testExpense, testPack, testReceipt } from './test-pack.js'

const lines = (csv: string): string[] => csv.replace(/^\uFEFF/, '').split('\n')

describe('formatExpensesCsv', () => {
  it('writes a converted expense with its rate and its receipts', () => {
    // #given
    const pack = testPack([
      testExpense({
        description: 'Example Hotel',
        category: 'Travel',
        amount: 2_000_000,
        currency: 'JPY',
        receipts: [testReceipt('r1'), testReceipt('r2', { content_type: 'image/jpeg' })],
      }),
    ])

    // #then
    expect(lines(formatExpensesCsv(pack))).toEqual([
      'Date,Description,Category,Source,Tags,Amount,Currency,Rate,Rate date,Amount in USD,Receipts,Note',
      '2026-03-02,Example Hotel,Travel,Business,,20000.00,JPY,157.45,2026-03-02,127.02,"receipts/Travel/2026-03-02 Example Hotel 20000.00 JPY.pdf; receipts/Travel/2026-03-02 Example Hotel 20000.00 JPY.jpg",',
    ])
  })

  it('leaves the rate empty in the home currency, and the converted amount without a rate', () => {
    // #given
    const pack = testPack([
      testExpense({ route_type: 'personal', tags: '+deductible +phone' }),
      testExpense({ currency: 'TWD' }),
    ])

    // #then
    expect(lines(formatExpensesCsv(pack)).slice(1)).toEqual([
      '2026-03-02,Corner Cafe,Meals,Personal +deductible,"\t+deductible +phone",45.50,USD,,,45.50,,No receipt',
      '2026-03-02,Corner Cafe,Meals,Business,,45.50,TWD,,,,,"No receipt; No rate"',
    ])
  })

  it('keeps text that looks like a formula as text', () => {
    // #given
    const pack = testPack([testExpense({ description: '=1+2', category: '@Meals' })])

    // #then
    expect(lines(formatExpensesCsv(pack))[1]).toContain('2026-03-02,"\t=1+2","\t@Meals",')
  })

  it('starts with the mark that makes Excel read other scripts correctly', () => {
    expect(formatExpensesCsv(testPack([testExpense({ description: '居酒屋' })]))).toMatch(
      /^\uFEFFDate,/,
    )
  })

  it('adds up to the total', () => {
    // #given
    const pack = testPack(
      [333, 777, 1111, 4999].map((amount) => testExpense({ amount, currency: 'EUR' })),
    )

    // #when
    const { data } = Papa.parse<Record<string, string>>(formatExpensesCsv(pack), { header: true })

    // #then
    const cents = data.map((row) => Math.round(Number(row['Amount in USD']) * 100))
    expect(cents.reduce((total, amount) => total + amount, 0)).toBe(pack.totals.home)
  })
})
