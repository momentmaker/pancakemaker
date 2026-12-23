import { describe, expect, it } from 'vitest'
import { parseAmount } from './amount.js'

describe('parseAmount', () => {
  it.each([
    ['12', 1200],
    ['12.5', 1250],
    ['.50', 50],
    [' 4.50 ', 450],
    ['1,200', 120000],
    ['1,234.56', 123456],
    ['1,234,567.89', 123456789],
  ])('reads %j as %i cents', (typed, cents) => {
    expect(parseAmount(typed)).toBe(cents)
  })

  it.each([
    '',
    'abc',
    '12,50',
    '4,50',
    '1.234,56',
    '1,2345',
    '1234,567',
    '1.2.3',
    '4.505',
    '12 usd',
    '7-eleven',
    '1e3',
  ])('refuses %j instead of guessing', (typed) => {
    expect(parseAmount(typed)).toBeNull()
  })
})
