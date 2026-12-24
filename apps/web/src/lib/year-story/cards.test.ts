import { describe, expect, it } from 'vitest'
import type { YearExpense } from '../year-comparison.js'
import { tellYear, type StoryCard, type YearStoryInput } from './cards.js'
import { eachMonth, storyExpense } from './test-story.js'

const HOSTING = { category_id: 'hosting', category_name: 'Hosting', category_color: '#f472b6' }

const tell = (expenses: YearExpense[], changes: Partial<YearStoryInput> = {}): StoryCard[] =>
  tellYear({
    year: '2026',
    through: null,
    expenses,
    before: null,
    series: [],
    convert: (amount, currency) => (currency === 'XYZ' ? 0 : amount),
    canConvert: (currency) => currency !== 'XYZ',
    ...changes,
  })

function card<K extends StoryCard['kind']>(
  cards: StoryCard[],
  kind: K,
): Extract<StoryCard, { kind: K }> | undefined {
  return cards.find((one): one is Extract<StoryCard, { kind: K }> => one.kind === kind)
}

const kinds = (cards: StoryCard[]): string[] => cards.map(({ kind }) => kind)

describe('tellYear', () => {
  it('says nothing about a year with fewer than ten expenses', () => {
    expect(tell(eachMonth('2026', 9))).toEqual([])
    expect(tell(eachMonth('2026', 10))).not.toEqual([])
  })

  it('starts with the cover and ends with the summary', () => {
    const cards = tell(eachMonth('2026'), { through: '2026-12-24' })
    expect(cards[0]).toMatchObject({ kind: 'cover', year: '2026', through: '2026-12-24' })
    expect(cards.at(-1)).toMatchObject({ kind: 'summary', year: '2026', total: 12000 })
  })

  it('leaves out every card without anything to say', () => {
    const sameDays = eachMonth('2026', 12).map((row) => ({ ...row, date: '2026-03-05' }))
    expect(kinds(tell(sameDays))).toEqual(['cover', 'flipped', 'biggest', 'summary'])
  })
})

describe('how many were flipped', () => {
  it('counts all, and names the first of the busiest months', () => {
    const expenses = [
      ...eachMonth('2026'),
      storyExpense('2026-08-01'),
      storyExpense('2026-06-01', { currency: 'XYZ' }),
    ]
    expect(card(tell(expenses), 'flipped')).toEqual({
      kind: 'flipped',
      count: 14,
      before: null,
      busiest: { month: '2026-06', count: 2 },
    })
  })

  it('adds the year before when both can be compared', () => {
    const before = { year: '2025', expenses: eachMonth('2025', 8) }
    expect(card(tell(eachMonth('2026'), { before }), 'flipped')?.before).toEqual({
      year: '2025',
      count: 8,
      through: null,
    })
  })

  it('doesn’t when a route was hardly logged then', () => {
    const before = { year: '2025', expenses: eachMonth('2025', 12, { route_type: 'business' }) }
    const expenses = [...eachMonth('2026'), ...eachMonth('2026', 12, { route_type: 'business' })]
    const cards = tell(expenses, { before })
    expect(card(cards, 'flipped')?.before).toBeNull()
    expect(card(cards, 'changed')).toBeUndefined()
  })
})

describe('the stack', () => {
  it('has the five largest categories, the largest first', () => {
    const expenses = Array.from({ length: 12 }, (_, i) =>
      storyExpense('2026-03-05', {
        amount: 100 * (1 + (i % 6)),
        category_id: `c${i % 6}`,
        category_name: `Category ${i % 6}`,
      }),
    )
    const layers = card(tell(expenses), 'stack')!.layers
    expect(layers.map(({ name, amount }) => [name, amount])).toEqual([
      ['Category 5', 1200],
      ['Category 4', 1000],
      ['Category 3', 800],
      ['Category 2', 600],
      ['Category 1', 400],
    ])
  })

  it('needs two categories', () => {
    expect(card(tell(eachMonth('2026')), 'stack')).toBeUndefined()
  })
})

describe('the regular', () => {
  const named = (name: string, times: number, amount = 1000): YearExpense[] =>
    Array.from({ length: times }, () => storyExpense('2026-03-05', { description: name, amount }))

  it('is the name that was logged most often, however it was written', () => {
    const expenses = [...eachMonth('2026'), ...named('Corner Cafe', 2), ...named('corner cafe', 2)]
    expect(card(tell(expenses), 'regular')).toEqual({
      kind: 'regular',
      name: 'corner cafe',
      count: 4,
    })
  })

  it('is the more expensive one of two that are even', () => {
    const expenses = [...eachMonth('2026'), ...named('Cafe', 3), ...named('Books', 3, 5000)]
    expect(card(tell(expenses), 'regular')?.name).toBe('Books')
  })

  it.each([
    ['came only twice', named('Corner Cafe', 2)],
    ['has no name', named('', 5)],
  ])('isn’t one that %s', (_why, expenses) => {
    expect(card(tell([...eachMonth('2026'), ...expenses]), 'regular')).toBeUndefined()
  })
})

describe('the biggest', () => {
  it('is the most expensive one with its month', () => {
    const hotel = { description: ' Example Hotel ', amount: 90000 }
    const expenses = [...eachMonth('2026'), storyExpense('2026-06-10', hotel)]
    expect(card(tell(expenses), 'biggest')).toEqual({
      kind: 'biggest',
      name: 'Example Hotel',
      category: 'Travel',
      month: '2026-06',
      amount: 90000,
      currency: 'USD',
      withoutRate: false,
    })
  })

  it('is never one that can’t be converted', () => {
    const unknown = { description: 'Unknown', amount: 999999, currency: 'XYZ' }
    const expenses = [...eachMonth('2026'), storyExpense('2026-06-10', unknown)]
    expect(card(tell(expenses), 'biggest')?.name).not.toBe('Unknown')
  })
})

describe('the quiet griddle', () => {
  const on = (...dates: string[]): YearExpense[] => [
    ...Array.from({ length: 10 }, () => storyExpense(dates[0])),
    ...dates.slice(1).map((date) => storyExpense(date)),
  ]

  it('is the longest run of days between two expenses, with its first month', () => {
    const expenses = on('2026-06-01', '2026-06-05', '2026-06-30', '2026-07-10')
    expect(card(tell(expenses), 'quiet')).toEqual({
      kind: 'quiet',
      days: 24,
      from: '2026-06',
      to: '2026-06',
    })
  })

  it('knows its last month too', () => {
    expect(card(tell(on('2026-01-30', '2026-03-10')), 'quiet')).toMatchObject({
      from: '2026-01',
      to: '2026-03',
    })
    expect(card(tell(on('2026-01-20', '2026-02-01')), 'quiet')).toMatchObject({
      from: '2026-01',
      to: '2026-01',
    })
  })

  it('doesn’t count the days before the first and after the last one', () => {
    expect(card(tell(on('2026-06-01', '2026-06-03')), 'quiet')).toBeUndefined()
  })

  it.each([
    ['2026-06-04', undefined],
    ['2026-06-05', 3],
  ])('needs three days, so up to %s it is %s', (date, days) => {
    expect(card(tell(on('2026-06-01', date)), 'quiet')?.days).toBe(days)
  })
})

describe('the year before, while this one runs', () => {
  it.each([
    ['2024-12-24', '2023-12-24'],
    ['2024-02-29', '2023-02-28'],
  ])('counts only up to the same day: %s', (through, sameDay) => {
    const expenses = eachMonth('2024', 12, { amount: 2000 })
    const before = { year: '2023', expenses: eachMonth('2023') }
    const cards = tell(expenses, { year: '2024', through, before })
    expect(card(cards, 'flipped')?.before?.through).toBe(sameDay)
    expect(card(cards, 'changed')?.through).toBe(sameDay)
  })
})

describe('risen and sunk', () => {
  const before = {
    year: '2025',
    expenses: [...eachMonth('2025'), ...eachMonth('2025', 12, { ...HOSTING, amount: 5000 })],
  }

  it('names the category that grew most and the one that shrank most', () => {
    const expenses = [
      ...eachMonth('2026', 12, { amount: 1500 }),
      ...eachMonth('2026', 12, { ...HOSTING, amount: 4000 }),
    ]
    expect(card(tell(expenses, { before }), 'changed')).toEqual({
      kind: 'changed',
      year: '2025',
      through: null,
      risen: { name: 'Travel', difference: 6000 },
      sunk: { name: 'Hosting', difference: -12000 },
      withoutRate: false,
    })
  })

  it('can have only one of them', () => {
    const expenses = [...eachMonth('2026'), ...eachMonth('2026', 12, { ...HOSTING, amount: 4000 })]
    expect(card(tell(expenses, { before }), 'changed')).toMatchObject({
      risen: null,
      sunk: { name: 'Hosting' },
    })
  })
})

describe('the steady batter', () => {
  const series = [
    { name: 'Example Hosting', since: '2026-02-03' },
    { name: 'Gym', since: '2024-05-01' },
    { name: 'Later', since: '2027-01-02' },
  ]

  it('leaves out one that starts later in the running year', () => {
    const cards = tell(eachMonth('2026'), { through: '2026-02-02', series: [series[0]] })
    expect(card(cards, 'steady')).toBeUndefined()
  })

  it('counts the ones that ran in that year, with the oldest', () => {
    expect(card(tell(eachMonth('2026'), { series }), 'steady')).toEqual({
      kind: 'steady',
      count: 2,
      oldest: { name: 'Gym', since: '2024-05-01' },
    })
  })
})

describe('amounts without an exchange rate', () => {
  const foreign = { ...HOSTING, currency: 'XYZ' }

  it('are named by every card that would have used them', () => {
    const before = { year: '2025', expenses: eachMonth('2025', 12, { amount: 500 }) }
    const hosting = eachMonth('2026', 12, HOSTING)
    const cards = tell([...eachMonth('2026'), ...hosting, storyExpense('2026-05-01', foreign)], {
      before,
    })
    const flags = cards.flatMap((one) =>
      'withoutRate' in one ? [[one.kind, one.withoutRate]] : [],
    )
    expect(flags).toEqual([
      ['stack', true],
      ['biggest', true],
      ['changed', true],
      ['summary', true],
    ])
  })

  it('leave no total when there are no others', () => {
    expect(card(tell(eachMonth('2026', 12, foreign)), 'summary')?.total).toBeNull()
  })
})

it('sums up the best of the other cards', () => {
  const regular = Array.from({ length: 3 }, () =>
    storyExpense('2026-03-05', { ...HOSTING, description: 'Corner Cafe', amount: 9000 }),
  )
  const cards = tell([...eachMonth('2026'), ...regular])
  const layers = card(cards, 'stack')?.layers
  expect(layers).toHaveLength(2)
  expect(cards.at(-1)).toEqual({
    kind: 'summary',
    year: '2026',
    count: 15,
    busiest: '2026-03',
    layers,
    regular: 3,
    quietDays: 30,
    total: 39000,
    withoutRate: false,
  })
})
