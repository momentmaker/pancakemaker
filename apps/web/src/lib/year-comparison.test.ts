import { describe, expect, it } from 'vitest'
import {
  compareWithYear,
  compareYears,
  comparedRoutes,
  type CategoryChange,
  type ReportRoute,
  type YearExpense,
} from './year-comparison.js'

let count = 0

const expense = (date: string, changes: Partial<YearExpense> = {}): YearExpense => ({
  id: `expense-${count++}`,
  date,
  amount: 1000,
  currency: 'USD',
  description: 'Example Hosting',
  category_id: 'hosting',
  category_name: 'Hosting',
  category_color: '#60a5fa',
  route_type: 'business',
  ...changes,
})

const inMonths = (year: string, months: number, route: ReportRoute = 'business'): YearExpense[] =>
  Array.from({ length: months }, (_, index) =>
    expense(`${year}-${String(index + 1).padStart(2, '0')}-05`, { route_type: route }),
  )

describe('comparedRoutes', () => {
  const YEARS = { earlier: '2025', later: '2026' }

  it.each([
    [1, 12, { route: 'business', year: '2025', months: 1 }],
    [12, 5, { route: 'business', year: '2026', months: 5 }],
    [0, 3, { route: 'business', year: '2025', months: 0 }],
  ])('leaves out a route with %i months against %i', (earlier, later, leftOut) => {
    const expenses = { earlier: inMonths('2025', earlier), later: inMonths('2026', later) }
    expect(comparedRoutes(expenses, YEARS)).toEqual({ compared: [], leftOut: [leftOut] })
  })

  it.each([
    [6, 12],
    [3, 4],
    [1, 1],
  ])('compares a route with %i months against %i', (earlier, later) => {
    const expenses = { earlier: inMonths('2025', earlier), later: inMonths('2026', later) }
    expect(comparedRoutes(expenses, YEARS)).toEqual({ compared: ['business'], leftOut: [] })
  })

  it('counts a month once, and each route by itself', () => {
    const large = expense('2025-06-10', { route_type: 'personal', amount: 500000 })
    const expenses = {
      earlier: [large, { ...large, id: 'same-month' }, ...inMonths('2025', 12)],
      later: [...inMonths('2026', 12, 'personal'), ...inMonths('2026', 12)],
    }
    expect(comparedRoutes(expenses, YEARS)).toEqual({
      compared: ['business'],
      leftOut: [{ route: 'personal', year: '2025', months: 1 }],
    })
  })

  it('names no route without expenses in either year', () => {
    expect(comparedRoutes({ earlier: [], later: [] }, YEARS)).toEqual({ compared: [], leftOut: [] })
  })
})

const inDollars = (amount: number, currency: string): number =>
  currency === 'JPY' ? Math.round(amount / 150) : amount

const compare = (earlier: YearExpense[], later: YearExpense[]): CategoryChange[] =>
  compareYears(earlier, later, inDollars)

const NO_PARTS = { onlyLater: 0, onlyEarlier: 0, often: 0, perTime: 0 }

const times = (year: string, times: number, changes: Partial<YearExpense> = {}): YearExpense[] =>
  Array.from({ length: times }, () => expense(`${year}-03-05`, changes))

describe('compareYears', () => {
  it.each<[string, YearExpense[], YearExpense[], Partial<CategoryChange['parts']>]>([
    ['only in the later year', [], times('2026', 2), { onlyLater: 2000 }],
    ['only in the earlier year', times('2025', 2), [], { onlyEarlier: -2000 }],
    ['more often at the same price', times('2025', 4), times('2026', 9), { often: 5000 }],
    [
      'as often at another price',
      times('2025', 12),
      times('2026', 12, { amount: 1500 }),
      { perTime: 6000 },
    ],
    [
      'more often and at another price',
      times('2025', 4),
      times('2026', 6, { amount: 1500 }),
      { often: 2000, perTime: 3000 },
    ],
  ])('explains an expense that is there %s', (_when, earlier, later, parts) => {
    expect(compare(earlier, later)[0].parts).toEqual({ ...NO_PARTS, ...parts })
  })

  it('has parts that add up to the difference, whatever the cents', () => {
    let seed = 7
    const random = (below: number): number => {
      seed = (seed * 48271) % 2147483647
      return seed % below
    }
    const made = (year: string): YearExpense[] =>
      Array.from({ length: 1500 }, () =>
        expense(`${year}-03-05`, {
          category_id: `category-${random(200)}`,
          description: `name ${random(4)}`,
          amount: 1 + random(9999),
          currency: random(5) === 0 ? 'JPY' : 'USD',
        }),
      )
    const changes = compare(made('2025'), made('2026'))
    expect(changes.length).toBeGreaterThan(190)
    for (const { difference, parts, names, earlier, later } of changes) {
      const sum = parts.onlyLater + parts.onlyEarlier + parts.often + parts.perTime
      const ofNames = names.reduce((total, name) => total + name.difference, 0)
      expect([sum, ofNames, later - earlier]).toEqual([difference, difference, difference])
    }
  })

  it('shows a name as in its newest expense, with times and totals', () => {
    const [{ names }] = compare(times('2025', 2, { description: 'Example Hosting, Inc.' }), [
      expense('2026-01-05'),
      expense('2026-02-05', { description: 'example hosting', amount: 1300 }),
    ])
    expect(names).toEqual([
      {
        name: 'example hosting',
        earlier: { count: 2, total: 2000 },
        later: { count: 2, total: 2300 },
        difference: 300,
      },
    ])
  })

  it('groups expenses without a description', () => {
    const [{ names }] = compare(times('2025', 1, { description: null }), [
      expense('2026-01-05', { description: null, amount: 1200 }),
      expense('2026-02-05', { description: '—' }),
    ])
    expect(names.map(({ name, difference }) => [name, difference])).toEqual([['', 1200]])
  })

  it('puts the largest change first and leaves out what is the same', () => {
    const other = { category_id: 'books', category_name: 'Books' }
    const changes = compare(
      [
        ...times('2025', 3),
        ...times('2025', 1, other),
        ...times('2025', 1, { category_id: 'same' }),
      ],
      [
        ...times('2026', 1, { ...other, amount: 1500 }),
        ...times('2026', 1, { category_id: 'same' }),
      ],
    )
    expect(changes.map(({ id, difference }) => [id, difference])).toEqual([
      ['hosting', -3000],
      ['books', 500],
    ])
  })

  it('leaves out a name that is the same, but keeps two that cancel out', () => {
    const [change, ...others] = compare(
      [...times('2025', 1), ...times('2025', 1, { description: 'a' })],
      [...times('2026', 1), ...times('2026', 1, { description: 'b', amount: 1001 })],
    )
    expect(others).toEqual([])
    expect(change.names.map(({ name }) => name)).toEqual(['b', 'a'])
  })
})

describe('compareWithYear', () => {
  const canConvert = (currency: string): boolean => currency !== 'XYZ'
  const compareAll = (earlier: YearExpense[], later: YearExpense[]) =>
    compareWithYear({
      expenses: { earlier, later },
      years: { earlier: '2025', later: '2026' },
      convert: inDollars,
      canConvert,
    })

  it('compares only the routes that both years have enough of', () => {
    const comparison = compareAll(
      [...inMonths('2025', 12), expense('2025-06-10', { route_type: 'personal', amount: 500000 })],
      [
        ...inMonths('2026', 6),
        ...inMonths('2026', 12, 'personal').map((row) => ({ ...row, category_id: 'food' })),
      ],
    )
    expect(comparison).toMatchObject({
      compared: ['business'],
      leftOut: [{ route: 'personal', year: '2025', months: 1 }],
      percent: -50,
      categories: [{ id: 'hosting', difference: -6000 }],
    })
  })

  it('gives the months of the earlier year only when no route is left out', () => {
    const [earlier, later] = [inMonths('2025', 2), inMonths('2026', 2)]
    expect(compareAll(earlier, later).earlierMonths).toEqual([
      1000, 1000, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
    ])
    const personal = inMonths('2026', 12, 'personal')
    expect(compareAll(earlier, [...later, ...personal]).earlierMonths).toBeNull()
  })

  it('gives no months of the earlier year when one of its amounts can’t be converted', () => {
    const [earlier, later] = [inMonths('2025', 2), inMonths('2026', 2)]
    const unknown = expense('2025-05-01', { currency: 'XYZ' })
    expect(compareAll([...earlier, unknown], later).earlierMonths).toBeNull()
    expect(compareAll(earlier, [...later, unknown]).earlierMonths).not.toBeNull()
  })

  it('names a category it can’t convert, and gives no percentage', () => {
    const unknown = { category_id: 'travel', category_name: 'Travel', currency: 'XYZ' }
    const comparison = compareAll(
      [...times('2025', 1), ...times('2025', 1, unknown)],
      [...times('2026', 2), ...times('2026', 1, { ...unknown, currency: 'USD' })],
    )
    expect(comparison).toMatchObject({
      percent: null,
      unconverted: ['Travel'],
      categories: [{ id: 'hosting', difference: 1000 }],
    })
  })
})
