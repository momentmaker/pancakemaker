import { describe, expect, it } from 'vitest'
import { wrapText } from './wrap-text.js'

const upTo =
  (length: number) =>
  (text: string): boolean =>
    [...text].length <= length

describe('wrapText', () => {
  it('breaks between words', () => {
    expect(wrapText('It landed in June, in Travel.', upTo(12))).toEqual([
      'It landed in',
      'June, in',
      'Travel.',
    ])
  })

  it('splits a word that is wider than a line', () => {
    expect(wrapText('to Llanfairpwll now', upTo(6))).toEqual(['to', 'Llanfa', 'irpwll', 'now'])
  })

  it('keeps an emoji of several parts together', () => {
    const family = '👨‍👩‍👧'
    expect(wrapText(family.repeat(3), upTo(12))).toEqual([family.repeat(2), family])
  })

  it('ends the last line it may have in "…"', () => {
    expect(wrapText('one two three four', upTo(8), 2)).toEqual(['one two', 'three f…'])
  })

  it('adds no "…" when everything fits', () => {
    expect(wrapText(' one   two\nthree ', upTo(8), 2)).toEqual(['one two', 'three'])
  })

  it('has no line for nothing', () => {
    expect(wrapText('  ', upTo(8))).toEqual([])
  })
})
