import { describe, expect, it } from 'vitest'
import { formatCurrency } from './format.js'

describe('formatCurrency', () => {
  it.each([
    [450, 'USD', '$4.50'],
    [120000, 'JPY', '¥1,200'],
    [120000, 'KRW', '₩1,200'],
  ])('shows %i in %s as %s', (cents, currency, expected) => {
    expect(formatCurrency(cents, currency)).toBe(expected)
  })
})
