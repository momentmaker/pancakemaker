import { describe, expect, it } from 'vitest'
import type { TaxPackContents } from './contents.js'
import { formatSummaryHtml } from './summary-html.js'
import { testExpense, testPack, testReceipt } from './test-pack.js'

const read = (pack: TaxPackContents): Document =>
  new DOMParser().parseFromString(formatSummaryHtml(pack), 'text/html')

const rowsOf = (root: ParentNode): string[][] =>
  [...root.querySelectorAll('tr')].map((row) =>
    [...row.children].map((cell) => cell.textContent!.replace(/\s+/g, ' ').trim()),
  )

const hotel = testExpense({
  description: 'Example Hotel',
  category: 'Travel',
  amount: 2_000_000,
  currency: 'JPY',
  receipts: [testReceipt('r1')],
})

describe('formatSummaryHtml', () => {
  it('starts with the period, the currency, the date it was made and the counts', () => {
    // #when
    const header = read(testPack([hotel, testExpense()])).querySelector('header')!.textContent

    // #then
    for (const text of ['2026', 'USD', 'January 15, 2027', '2 expenses', '1 receipt']) {
      expect(header).toContain(text)
    }
  })

  it('totals by category and by month', () => {
    // #when
    const page = read(testPack([hotel, testExpense({ date: '2026-04-01', amount: 100_050 })]))

    // #then
    expect(rowsOf(page.querySelector('#categories')!)).toEqual([
      ['Category', 'Expenses', 'Amount in USD'],
      ['Meals', '1', '1,000.50'],
      ['Travel', '1', '127.02'],
      ['Total', '2', '1,127.52'],
    ])
    expect(rowsOf(page.querySelector('#months')!)).toEqual([
      ['Month', 'Expenses', 'Amount in USD'],
      ['March 2026', '1', '127.02'],
      ['April 2026', '1', '1,000.50'],
      ['Total', '2', '1,127.52'],
    ])
  })

  it('shows what was paid, the rate and the converted amount', () => {
    // #given
    const sunday = { ...hotel, date: '2026-03-08' }

    // #when
    const rows = rowsOf(read(testPack([hotel, sunday])).querySelector('#expenses')!)

    // #then
    expect(rows.slice(1)).toEqual([
      ['2026-03-02', 'Example Hotel', '20,000.00 JPY 157.45 JPY = 1 USD', '127.02', 'Receipt'],
      [
        '2026-03-08',
        'Example Hotel',
        '20,000.00 JPY 157.45 JPY = 1 USD on 2026-03-02',
        '127.02',
        'Receipt',
      ],
    ])
  })

  it('leaves out the other-currency column when everything is in the home currency', () => {
    expect(rowsOf(read(testPack([testExpense()])).querySelector('#expenses')!)).toEqual([
      ['Date', 'Description', 'Amount in USD', 'Receipts'],
      ['2026-03-02', 'Corner Cafe', '45.50', 'No receipt'],
    ])
  })

  it('gives amounts without a rate their own total', () => {
    // #when
    const page = read(testPack([hotel, testExpense({ currency: 'TWD', category: 'Travel' })]))

    // #then
    expect(rowsOf(page.querySelector('#categories')!)).toEqual([
      ['Category', 'Expenses', 'Amount in USD', 'Not converted'],
      ['Travel', '2', '127.02', '45.50 TWD'],
      ['Total', '2', '127.02', '45.50 TWD'],
    ])
    expect(page.querySelector('#expenses h3')!.textContent).toMatch(
      /Travel\s+127\.02 USD \+ 45\.50 TWD/,
    )
  })

  it('links to every receipt file, whatever its name holds', () => {
    // #given
    const pack = testPack([
      testExpense({
        description: '100% #1 "Café"',
        category: 'Meals & more',
        receipts: [testReceipt('r1'), testReceipt('r2')],
      }),
    ])

    // #when
    const links = [...read(pack).querySelectorAll('#expenses a')]

    // #then
    expect(links.map((link) => decodeURIComponent(link.getAttribute('href')!))).toEqual(
      pack.files.map(({ path }) => path),
    )
    expect(links.map((link) => new URL(link.getAttribute('href')!, 'file:///pack/').hash)).toEqual([
      '',
      '',
    ])
  })

  it('lists apart what has no receipt because there is none', () => {
    const page = read(
      testPack([testExpense({ description: 'Bank fee', tags: '+no-receipt' }), testExpense()]),
    )
    expect(page.querySelectorAll('#attention li')).toHaveLength(1)
    expect(page.querySelector('#no-receipt h2')!.textContent).toBe('No receipt exists')
    expect(page.querySelector('#no-receipt li')!.textContent).toContain('Bank fee')
  })

  it('calls for no attention when the only one without a receipt never had one', () => {
    const page = read(testPack([hotel, testExpense({ tags: '+no-receipt' })]))
    expect(page.querySelector('header')!.textContent).toContain('Nothing needs attention.')
    expect(page.querySelector('#attention')!.textContent).not.toContain('Every expense has its')
  })

  it('has no such list when there is none', () => {
    expect(read(testPack([hotel])).querySelector('#no-receipt')).toBeNull()
  })

  it('lists what needs attention', () => {
    // #given
    const pack = testPack(
      [
        testExpense({ description: 'No paper' }),
        testExpense({
          description: 'Lost files',
          receipts: [testReceipt('r1'), testReceipt('r3')],
        }),
        testExpense({
          description: 'Night market',
          currency: 'TWD',
          receipts: [testReceipt('r2')],
        }),
      ],
      { missingFiles: new Set(['r1', 'r3']) },
    )

    // #when
    const lists = [...read(pack).querySelectorAll('#attention h3')].map((heading) => [
      heading.textContent,
      heading.nextElementSibling!.textContent!.replace(/\s+/g, ' ').trim(),
    ])

    // #then
    expect(lists).toEqual([
      ['Without a receipt (1)', '2026-03-02 No paper 45.50 USD'],
      ['With receipts that couldn’t be included (1)', '2026-03-02 Lost files 45.50 USD'],
      ['Not converted, no exchange rate (1)', '2026-03-02 Night market 45.50 TWD'],
    ])
  })

  it('says so when nothing needs attention', () => {
    expect(read(testPack([hotel])).querySelector('#attention')!.textContent).toContain(
      'Every expense has its receipt',
    )
  })

  it('keeps HTML in names as text', () => {
    // #given
    const text = `<img src=x onerror=alert(1)> & "quotes" 'too'`

    // #when
    const page = read(
      testPack([
        testExpense({ description: text, category: text, receipts: [testReceipt('r1')] }),
        testExpense({ description: text, category: text }),
      ]),
    )

    // #then
    expect(page.querySelectorAll('img')).toHaveLength(0)
    expect(page.querySelector('#expenses bdi')!.textContent).toBe(text)
  })

  it('has no scripts, loads nothing and forbids both', () => {
    // #given
    const html = formatSummaryHtml(testPack([hotel]))

    // #then
    expect(html).not.toMatch(/<script|<link|<img|@import|https?:|\son\w+=/i)
    expect(html).toContain(
      `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'" />`,
    )
  })
})
