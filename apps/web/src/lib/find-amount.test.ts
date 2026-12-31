import { describe, expect, it } from 'vitest'
import { findAmount, type PageText } from './find-amount.js'

const at = (text: string, line: number, left = 0): PageText => ({
  text,
  box: { left, top: line / 100, width: 0.1, height: 0.008 },
})

const found = (pages: PageText[][], cents: number): string | null => {
  const mark = findAmount(pages, cents)
  return mark && `${mark.page}: ${pages[mark.page].find(({ box }) => box === mark.box)!.text}`
}

describe('findAmount', () => {
  it.each([
    ['$15.96', 1596],
    ['15,96 €', 1596],
    ['Total: $1,234.50', 123450],
    ['1.234,50', 123450],
    ['1 234,50', 123450],
    ['CHF 1’234.50', 123450],
    ['$1234.50', 123450],
    ['¥1,200', 120000],
    ['¥1200', 120000],
    ['You paid $15.96.', 1596],
    ['$0.99', 99],
    ['$120', 12000],
    ['120 €', 12000],
    ['120 USD', 12000],
    ['1.200', 120000],
    ['Total 120', 12000],
  ])('finds the amount in “%s”', (text, cents) => {
    expect(found([[at(text, 1)]], cents)).toBe(`0: ${text}`)
  })

  it.each([
    ['$115.96', 1596],
    ['$2,159.60', 15960],
    ['15.967', 1596],
    ['1.15.96', 1596],
    ['Order 2026-1596', 1596],
    ['Dec 12', 1200],
    ['1 234,50', 23450],
    ['1\u202f234,50', 23450],
    ['CHF 1’234.50', 23450],
    ["CHF 1'234.50", 23450],
    ['Suite 120', 12000],
    ['Dec 31, 2026', 202600],
    ['$0.00', 0],
  ])('doesn’t take “%s” for another amount', (text, cents) => {
    expect(findAmount([[at(text, 1)]], cents)).toBeNull()
  })

  it('prefers the line that says total', () => {
    // #given
    const page = [
      at('Songbook', 1),
      at('$15.96', 1, 0.8),
      at('Total', 5),
      at('$15.96', 5, 0.8),
      at('Visa', 9),
      at('$15.96', 9, 0.8),
    ]

    // #when
    const mark = findAmount([page], 1596)

    // #then
    expect(mark).toEqual({ page: 0, box: page[3].box })
  })

  it.each(['Subtotal', 'Sub-total', 'Sub total'])('doesn’t prefer the line of a %s', (label) => {
    // #given
    const page = [at(label, 1), at('$15.96', 1, 0.8), at('Paid', 5), at('$15.96', 5, 0.8)]

    // #when
    const mark = findAmount([page], 1596)

    // #then
    expect(mark).toEqual({ page: 0, box: page[3].box })
  })

  it('prefers a price to a bare number on a line with a total', () => {
    // #given
    const page = [at('Amount due $120.00', 1), at('Total items: 120', 5), at('Suite 120', 9)]

    // #when
    const mark = findAmount([page], 12000)

    // #then
    expect(mark).toEqual({ page: 0, box: page[0].box })
  })

  it('takes the last one when no line says total', () => {
    // #given
    const pages = [[at('$15.96', 1)], [at('$15.96', 2), at('$3.00', 3)]]

    // #when
    const mark = findAmount(pages, 1596)

    // #then
    expect(mark).toEqual({ page: 1, box: pages[1][0].box })
  })
})
