import { describe, expect, it } from 'vitest'
import { packFileName, receiptPath } from './file-names.js'

const receipt = {
  category: 'Travel',
  date: '2026-03-02',
  title: 'Example Hotel',
  amount: 2_000_000,
  currency: 'JPY',
  contentType: 'application/pdf' as const,
}
const pathOf = (change: Partial<typeof receipt>, taken = new Set<string>()): string =>
  receiptPath({ ...receipt, ...change }, 'USD', taken)

describe('receiptPath', () => {
  it('names a file by its category, date, description and amount', () => {
    expect(pathOf({})).toBe('receipts/Travel/2026-03-02 Example Hotel 20000.00 JPY.pdf')
  })

  it('leaves out the home currency', () => {
    expect(pathOf({ currency: 'USD', amount: 4550 })).toBe(
      'receipts/Travel/2026-03-02 Example Hotel 45.50.pdf',
    )
  })

  it.each([
    ['image/jpeg', 'jpg'],
    ['image/png', 'png'],
    ['image/webp', 'webp'],
  ])('ends %s in .%s', (contentType, extension) => {
    expect(
      receiptPath(
        { ...receipt, contentType: contentType as typeof receipt.contentType },
        'USD',
        new Set(),
      ),
    ).toMatch(new RegExp(`\\.${extension}$`))
  })

  it.each([
    ['a slash', 'Lunch 1/2', 'Lunch 1-2'],
    ['every character Windows refuses', 'a<b>c:d"e\\f|g?h*i', 'a-b-c-d-e-f-g-h-i'],
    ['the separator of the Receipts column', 'Lunch; dinner', 'Lunch- dinner'],
    ['line breaks and tabs', 'Lunch\r\n\tdinner', 'Lunch dinner'],
    ['marks that turn text around', 'Lunch\u202Efdp', 'Lunchfdp'],
    ['nothing but dots', '...', 'Receipt'],
  ])('replaces %s in a description', (_name, title, expected) => {
    expect(pathOf({ title })).toBe(`receipts/Travel/2026-03-02 ${expected} 20000.00 JPY.pdf`)
  })

  it.each([
    ['..', 'Other'],
    ['../../Desktop', 'Desktop'],
    ['.hidden', 'hidden'],
    ['A/B', 'A-B'],
    ['Meals.', 'Meals'],
    ['Con', '_Con'],
    ['lpt1.old', '_lpt1.old'],
    ['Context', 'Context'],
    ['旅行', '旅行'],
  ])('puts the category %s in the folder %s', (category, folder) => {
    expect(pathOf({ category }).split('/')).toEqual(['receipts', folder, expect.any(String)])
  })

  it('cuts a long description between two characters', () => {
    // #when
    const path = pathOf({ title: '🧾'.repeat(80) })

    // #then
    expect(path).toBe(`receipts/Travel/2026-03-02 ${'🧾'.repeat(50)} 20000.00 JPY.pdf`)
  })

  it('numbers names that would clash, also when only capitals or stored accents differ', () => {
    // #given
    const taken = new Set<string>()
    const names = ['Café', 'CAFÉ', 'Cafe\u0301']

    // #then
    expect(names.map((title) => pathOf({ title }, taken).split('/')[2])).toEqual([
      '2026-03-02 Café 20000.00 JPY.pdf',
      '2026-03-02 CAFÉ 20000.00 JPY (2).pdf',
      '2026-03-02 Café 20000.00 JPY (3).pdf',
    ])
  })

  it.each([
    ['straße', 'STRASSE'],
    ['ﬁsh', 'fish'],
  ])('numbers %s and %s, which are one name on a Mac', (first, second) => {
    // #given
    const taken = new Set<string>()
    pathOf({ title: first }, taken)

    // #then
    expect(pathOf({ title: second }, taken)).toContain('(2)')
  })

  it('numbers clashes across folders that differ only by capitals', () => {
    // #given
    const taken = new Set<string>()
    pathOf({}, taken)

    // #then
    expect(pathOf({ category: 'TRAVEL' }, taken)).toBe(
      'receipts/TRAVEL/2026-03-02 Example Hotel 20000.00 JPY (2).pdf',
    )
  })
})

describe('packFileName', () => {
  it.each([
    ['2026-01-01', '2026-12-31', 'pancakemaker-tax-2026.zip'],
    ['2026-01-01', '2026-03-31', 'pancakemaker-tax-2026-01-01-to-2026-03-31.zip'],
    ['2025-01-01', '2026-12-31', 'pancakemaker-tax-2025-01-01-to-2026-12-31.zip'],
  ])('names %s to %s', (from, to, name) => {
    expect(packFileName({ from, to })).toBe(name)
  })
})
