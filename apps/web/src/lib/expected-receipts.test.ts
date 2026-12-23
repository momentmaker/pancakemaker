import { describe, expect, it } from 'vitest'
import type { ExpectedReceipt } from '../sync/ai-api.js'
import { findLookalikes, optionText } from './expected-receipts.js'

const FSI = '\u2068'
const PDI = '\u2069'

const lunch = (changes: Partial<ExpectedReceipt> = {}): ExpectedReceipt => ({
  id: 'one',
  file_name: 'image.jpg',
  vendor: 'Example Diner',
  date: '2026-12-11',
  total: '12.00',
  currency: 'USD',
  expense: {
    date: '2026-12-10',
    amount: '12.50',
    currency: 'USD',
    description: 'Lunch',
    category: 'Food',
    receipts: 0,
  },
  ...changes,
})

const described = (description: string | null): ExpectedReceipt =>
  lunch({ expense: { ...lunch().expense!, description } })

describe('findLookalikes', () => {
  it('finds expenses with the same date, name, amount and file name', () => {
    const two = lunch({ id: 'two', vendor: 'Corner Cafe' })
    expect(findLookalikes([lunch(), two])).toEqual(new Set(['one', 'two']))
  })

  it.each([
    ['file name', lunch({ id: 'two', file_name: 'lunch.jpg' })],
    ['name', { ...described('Dinner'), id: 'two' }],
    ['date', { ...lunch(), id: 'two', expense: { ...lunch().expense!, date: '2026-12-09' } }],
    ['amount', { ...lunch(), id: 'two', expense: { ...lunch().expense!, amount: '9.00' } }],
  ])('leaves out those with another %s', (_, other) => {
    expect(findLookalikes([lunch(), other])).toEqual(new Set())
  })
})

describe('optionText', () => {
  it('tells an expense by its date, amount, name and file name', () => {
    expect(optionText(lunch(), false)).toBe(
      `Dec 10, 2026 · $12.50 · ${FSI}Lunch${PDI} · ${FSI}image.jpg${PDI}`,
    )
  })

  it('adds what the AI read when asked to', () => {
    expect(optionText(lunch(), true)).toContain(
      `receipt: ${FSI}Example Diner${PDI}, Dec 11, 2026, $12.00`,
    )
  })

  it('names an expense without a description by its category', () => {
    expect(optionText(described(null), false)).toContain(`no description, ${FSI}Food${PDI}`)
  })

  it('tells a deleted expense by what the AI read', () => {
    expect(optionText(lunch({ expense: null }), true)).toBe(
      `Deleted expense · receipt: ${FSI}Example Diner${PDI}, Dec 11, 2026, $12.00 · ${FSI}image.jpg${PDI}`,
    )
  })

  it('shortens a long name', () => {
    expect(optionText(described('é'.repeat(100)), false)).toContain(`${'é'.repeat(59)}…${PDI}`)
  })

  it('keeps the direction of a name from reaching the rest', () => {
    expect(optionText(described('a\u202e\u2069b'), false)).toContain(`${FSI}ab${PDI}`)
  })
})
