import { describe, expect, it } from 'vitest'
import { findAmount, type PageText } from './find-amount.js'

const at = (text: string, line: number, left = 0): PageText => ({
  text,
  box: { left, top: line / 100, width: 0.1, height: 0.008 },
})

describe('findAmount', () => {
  it.each([
    ['$15.96', 1596],
    ['15,96 €', 1596],
    ['Total: $1,234.50', 123450],
    ['1.234,50', 123450],
    ['1 234,50', 123450],
    ['1\u202f234,50 €', 123450],
    ['CHF 1’234.50', 123450],
    ["CHF 1'234.50", 123450],
    ['$1234.50', 123450],
    ['$1,234,567.00', 123456700],
    ['You paid $15.96.', 1596],
    ['$0.99', 99],
    ['12/30/2026 120.00', 12000],
    ['VISA 4242 150.00', 15000],
  ])('finds the amount in “%s”', (text, cents) => {
    expect(findAmount([[at(text, 1)]], cents)?.page).toBe(0)
  })

  it.each([
    ['¥1,200', 120000],
    ['¥1200', 120000],
    ['1.200', 120000],
    ['$120', 12000],
    ['120€', 12000],
    ['120 USD', 12000],
    ['USD 120', 12000],
    ['120 000 JPY', 12000000],
    ['980円', 98000],
    ['120 kr', 12000],
    ['Rs. 120', 12000],
    ['$3 off', 300],
  ])('finds the whole amount in “%s”', (text, cents) => {
    expect(findAmount([[at(text, 1)]], cents)?.page).toBe(0)
  })

  it.each([
    ['$115.96', 1596],
    ['$2,159.60', 15960],
    ['15.967', 1596],
    ['1.15.96', 1596],
    ['Order 2026-1596', 1596],
    ['$0.00', 0],
    ['1 234,50', 23450],
    ['1\u202f234,50', 23450],
    ['CHF 1’234.50', 23450],
    ["CHF 1'234.50", 23450],
    ['Total CHF 1’234.50', 100],
    ['Total 1 234,50', 100],
    ['Total: $ 120 000', 12000],
  ])('doesn’t take a part of “%s” for the amount', (text, cents) => {
    expect(findAmount([[at(text, 1)]], cents)).toBeNull()
  })

  it.each([
    ['Dec 12', 1200],
    ['12.31.2026', 1231],
    ['Dec 31, 2026', 202600],
    ['31 DEC 2026', 202600],
    ['Suite 120', 12000],
    ['120 OAK ST', 12000],
    ['STE 120', 12000],
    ['2 PCS', 200],
    ['Total items: 3', 300],
    ['Total incl. 20% VAT', 2000],
    ['VAT 20.00 %', 2000],
    ['120 $35.00', 12000],
    ['35.00 € 120', 12000],
  ])('doesn’t take the other number in “%s” for the amount', (text, cents) => {
    expect(findAmount([[at(text, 1)]], cents)).toBeNull()
  })

  it.each([
    ['before', [at('Amount paid', 1), at('$', 1, 0.7), at('120', 1, 0.8)]],
    ['after', [at('合計', 1), at('120', 1, 0.7), at('円', 1, 0.8)]],
  ])('finds a currency that is a separate text %s the number', (_, page) => {
    // #when
    const mark = findAmount([page], 12000)

    // #then
    expect(mark?.box).toBe(page.find(({ text }) => text === '120')!.box)
  })

  it('doesn’t take the currency of the next column', () => {
    // #given
    const page = [at('120', 1), at('$', 1, 0.7), at('35.00', 1, 0.8)]

    // #when
    const mark = findAmount([page], 12000)

    // #then
    expect(mark).toBeNull()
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

  it('takes the last one when no line says total', () => {
    // #given
    const pages = [[at('$15.96', 1)], [at('$15.96', 2), at('$3.00', 3)]]

    // #when
    const mark = findAmount(pages, 1596)

    // #then
    expect(mark).toEqual({ page: 1, box: pages[1][0].box })
  })
})
