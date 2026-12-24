import { describe, expect, it } from 'vitest'
import type { PackGroup } from './contents.js'
import { testExpense, testPack, testReceipt } from './test-pack.js'

const hotel = testExpense({
  description: 'Example Hotel',
  category: 'Travel',
  amount: 2_000_000,
  currency: 'JPY',
})

describe('describeTaxPack', () => {
  it('converts an expense at the rate of its date', () => {
    // #when
    const [expense] = testPack([hotel]).expenses

    // #then
    expect([expense.homeAmount, expense.rate]).toEqual([
      12702,
      { rate: 157.45, date: '2026-03-02' },
    ])
  })

  it('keeps an expense in the home currency as it is', () => {
    // #when
    const [expense] = testPack([testExpense()]).expenses

    // #then
    expect([expense.homeAmount, expense.rate, expense.notes]).toEqual([4550, null, ['No receipt']])
  })

  it('totals a currency without a rate by itself', () => {
    // #given
    const taxi = { currency: 'TWD', category: 'Travel' }

    // #when
    const pack = testPack([
      hotel,
      testExpense({ ...taxi, amount: 30_000 }),
      testExpense({ ...taxi, amount: 12_050 }),
    ])

    // #then
    expect(pack.totals).toEqual({
      count: 3,
      home: 12702,
      unconverted: [{ currency: 'TWD', amount: 42_050 }],
    })
  })

  it('totals by category with the largest first, joining Business and Personal', () => {
    // #when
    const { categories } = testPack([
      testExpense({ amount: 1000 }),
      testExpense({ category: 'Office', amount: 2500 }),
      testExpense({ amount: 2000, route_type: 'personal', tags: '+deductible' }),
      testExpense({ category: 'Rent', amount: 90_000, currency: 'TWD' }),
    ])

    // #then
    expect(categories.map(({ name, count, home }) => [name, count, home])).toEqual([
      ['Meals', 2, 3000],
      ['Office', 1, 2500],
      ['Rent', 1, 0],
    ])
  })

  it('totals by month with the oldest first', () => {
    // #when
    const { months } = testPack([
      testExpense({ date: '2026-01-31', amount: 100 }),
      testExpense({ date: '2026-02-01', amount: 200 }),
      testExpense({ date: '2026-02-28', amount: 300 }),
    ])

    // #then
    expect(months.map(({ name, home }) => [name, home])).toEqual([
      ['2026-01', 100],
      ['2026-02', 500],
    ])
  })

  it('adds up rounded amounts, so that every table comes to the same total', () => {
    // #given
    const pack = testPack(
      ['2026-03-02', '2026-04-02', '2026-06-01', '2026-07-01'].flatMap((date, index) =>
        [333, 777, 1111].map((amount) =>
          testExpense({ date, amount, currency: 'EUR', category: `Category ${index % 2}` }),
        ),
      ),
    )
    const sum = (groups: PackGroup[]): number =>
      groups.reduce((total, group) => total + group.home, 0)

    // #then
    const listed = pack.expenses.reduce((total, expense) => total + expense.homeAmount!, 0)
    expect([pack.totals.home, sum(pack.categories), sum(pack.months)]).toEqual([
      listed,
      listed,
      listed,
    ])
  })

  it('lists the files of an expense with several receipts', () => {
    // #when
    const pack = testPack([{ ...hotel, receipts: [testReceipt('r1'), testReceipt('r2')] }])

    // #then
    const paths = [
      'receipts/Travel/2026-03-02 Example Hotel 20000.00 JPY.pdf',
      'receipts/Travel/2026-03-02 Example Hotel 20000.00 JPY (2).pdf',
    ]
    expect([pack.expenses[0].files, pack.files]).toEqual([
      paths,
      [
        { path: paths[0], receiptId: 'r1' },
        { path: paths[1], receiptId: 'r2' },
      ],
    ])
  })

  it('names what an expense lacks', () => {
    // #when
    const pack = testPack(
      [
        testExpense({ receipts: [testReceipt('r1'), testReceipt('r2')] }),
        testExpense({ currency: 'TWD' }),
        testExpense({ receipts: [testReceipt('r3')] }),
      ],
      { missingFiles: new Set(['r2']) },
    )

    // #then
    expect(pack.expenses.map(({ files, notes }) => [files.length, notes])).toEqual([
      [1, ['Receipt not included']],
      [0, ['No receipt', 'No rate']],
      [1, []],
    ])
  })

  it('tells a missing receipt from one that doesn’t exist', () => {
    // #when
    const { expenses, counts } = testPack([
      testExpense({ tags: '+no-receipt' }),
      testExpense({ tags: '+no-receipt', receipts: [testReceipt('r1')] }),
      testExpense(),
    ])

    // #then
    expect(expenses.map(({ notes }) => notes)).toEqual([['No receipt exists'], [], ['No receipt']])
    expect(counts).toMatchObject({ withoutReceipt: 1, noReceiptExists: 1 })
  })

  it('counts what was converted and what is missing', () => {
    // #when
    const { counts } = testPack(
      [
        { ...hotel, receipts: [testReceipt('r1'), testReceipt('r2')] },
        testExpense({ currency: 'TWD' }),
        testExpense(),
      ],
      { missingFiles: new Set(['r1', 'r2']) },
    )

    // #then
    expect(counts).toEqual({
      converted: 1,
      withoutReceipt: 2,
      noReceiptExists: 0,
      missingFiles: 2,
      withoutRate: 1,
    })
  })

  it.each([
    ['the description', { description: ' Taxi ', vendor: 'Example Cabs' }, 'Taxi'],
    ['the vendor on a receipt', { description: ' ', vendor: 'Example Cabs' }, 'Example Cabs'],
    ['the category', { description: '', vendor: null }, 'Meals'],
  ])('calls an expense by %s', (_name, { description, vendor }, title) => {
    // #given
    const receipts = [testReceipt('r1'), testReceipt('r2', { vendor })]

    // #then
    expect(testPack([testExpense({ description, receipts })]).expenses[0].title).toBe(title)
  })

  it.each([
    ['the dates asked for', { from: '2026-01-01', to: '2026-06-30' }, '2026-01-01', '2026-06-30'],
    ['the first expense and today', {}, '2026-03-02', '2026-07-01'],
  ])('covers %s', (_name, range, from, to) => {
    expect(testPack([hotel], { range, today: '2026-07-01' }).period).toEqual({ from, to })
  })

  it('keeps only letters, digits and dashes in dates and currency codes', () => {
    // #given
    const expense = testExpense({
      date: '../../../up<style>',
      currency: 'X\n# Do',
      receipts: [testReceipt('r1')],
    })

    // #when
    const pack = testPack([expense], { homeCurrency: 'U<b>', range: {} })

    // #then
    expect(pack.expenses[0]).toMatchObject({ date: 'upstyle', currency: 'XDo' })
    expect(pack.files[0].path).toBe('receipts/Meals/upstyle Corner Cafe 45.50 XDo.pdf')
    expect([pack.homeCurrency, pack.period.from]).toEqual(['Ub', 'upstyle'])
  })

  it('covers an expense dated later than today', () => {
    // #given
    const later = testExpense({ date: '2026-08-15' })

    // #then
    expect(testPack([hotel, later], { range: {}, today: '2026-07-01' }).period.to).toBe(
      '2026-08-15',
    )
  })
})
