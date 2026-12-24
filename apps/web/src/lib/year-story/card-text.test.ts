import { describe, expect, it } from 'vitest'
import type { StoryCard } from './cards.js'
import { cardText, hasCategories, type CardText, type CardView } from './card-text.js'

const OPEN: CardView = { amounts: true, names: true, voice: 'you', currency: 'USD' }
const HIDDEN: CardView = { amounts: false, names: false, voice: 'me', currency: 'USD' }

const LAYERS = [
  { name: 'Travel', color: '#60a5fa', amount: 90000 },
  { name: 'Meals', color: '#f472b6', amount: 30000 },
]

const summary: StoryCard = {
  kind: 'summary',
  year: '2026',
  count: 312,
  total: 120000,
  busiest: '2026-08',
  layers: LAYERS,
  regular: 41,
  quietDays: 9,
  withoutRate: false,
}

const show = (card: StoryCard, view: CardView): string[] => {
  const { title, lines } = cardText(card, view)
  return [title, ...lines]
}

describe('cardText', () => {
  it.each<[string, StoryCard, string[], string[]]>([
    [
      'the cover',
      { kind: 'cover', year: '2026', through: null, layers: LAYERS },
      ['2026 in pancakes', 'A whole year on the griddle'],
      ['2026 in pancakes', 'A whole year on the griddle'],
    ],
    [
      'the cover of a running year',
      { kind: 'cover', year: '2026', through: '2026-12-24', layers: LAYERS },
      ['2026 in pancakes', 'So far, up to December 24'],
      ['2026 in pancakes', 'So far, up to December 24'],
    ],
    [
      'how many were flipped',
      {
        kind: 'flipped',
        count: 312,
        before: { year: '2025', count: 280, through: null },
        busiest: { month: '2026-08', count: 55 },
      },
      ['You flipped 312 pancakes', 'August was the busiest, with 55.', 'In 2025 it was 280.'],
      ['I flipped 312 pancakes', 'August was the busiest, with 55.', 'In 2025 it was 280.'],
    ],
    [
      'the stack',
      { kind: 'stack', layers: LAYERS, withoutRate: false },
      ['Your stack', 'Travel $900.00', 'Meals $300.00'],
      ['My stack', 'Travel', 'Meals'],
    ],
    [
      'the regular',
      { kind: 'regular', name: 'Corner Cafe', count: 41 },
      ['Your regular', 'Corner Cafe', 'It came back 41 times.'],
      ['My regular', 'One name came back 41 times.'],
    ],
    [
      'the biggest',
      {
        kind: 'biggest',
        name: 'Example Hotel',
        category: 'Travel',
        month: '2026-06',
        amount: 90000,
        currency: 'USD',
        withoutRate: false,
      },
      ['Your biggest pancake', 'Example Hotel', '$900.00', 'It landed in June, in Travel.'],
      ['My biggest pancake', 'It landed in June, in Travel.'],
    ],
    [
      'the quiet griddle',
      { kind: 'quiet', days: 9, from: '2026-03', to: '2026-03' },
      ['The quiet griddle', '9 days without a single pancake', 'That was in March.'],
      ['The quiet griddle', '9 days without a single pancake', 'That was in March.'],
    ],
    [
      'risen and sunk',
      {
        kind: 'changed',
        year: '2025',
        through: null,
        risen: { name: 'Travel', difference: 60000 },
        sunk: { name: 'Meals', difference: -20000 },
        withoutRate: false,
      },
      [
        'Risen and sunk',
        'Travel rose the most: +$600.00',
        'Meals sank the most: −$200.00',
        'Compared with 2025',
      ],
      ['Risen and sunk', 'Travel rose the most', 'Meals sank the most', 'Compared with 2025'],
    ],
    [
      'the steady batter',
      { kind: 'steady', count: 12, oldest: { name: 'Example Hosting', since: '2021-03-04' } },
      [
        'The steady batter',
        '12 charges keep coming back.',
        'The oldest is Example Hosting, since March 2021.',
      ],
      ['The steady batter', '12 charges keep coming back.', 'The oldest one since March 2021.'],
    ],
    [
      'the summary',
      summary,
      [
        '2026 in pancakes',
        '312 pancakes',
        '$1,200.00 in all',
        'Busiest month: August',
        'Thickest layer: Travel',
        'The regular: 41 times',
        'Quietest stretch: 9 days',
      ],
      [
        '2026 in pancakes',
        '312 pancakes',
        'Busiest month: August',
        'Thickest layer: Travel',
        'The regular: 41 times',
        'Quietest stretch: 9 days',
      ],
    ],
  ])('tells %s, open and hidden', (_what, card, open, hidden) => {
    expect(show(card, OPEN)).toEqual(open)
    expect(show(card, HIDDEN)).toEqual(hidden)
  })

  it.each<[string, StoryCard, string]>([
    [
      'one charge',
      { kind: 'steady', count: 1, oldest: { name: 'Gym', since: '2026-03-04' } },
      '1 charge keeps coming back.',
    ],
    [
      'only a rise',
      {
        kind: 'changed',
        year: '2025',
        through: null,
        risen: { name: 'Travel', difference: 1 },
        sunk: null,
        withoutRate: false,
      },
      'Travel rose the most',
    ],
  ])('fits %s', (_what, card, line) => {
    expect(cardText(card, HIDDEN).lines).toContain(line)
  })

  it('names both months of a quiet stretch over the end of one', () => {
    const quiet = { kind: 'quiet', days: 38, from: '2026-01', to: '2026-03' } as const
    expect(cardText(quiet, HIDDEN).lines).toContain('That was from January to March.')
  })

  it.each<[string, StoryCard, CardView, boolean]>([
    ['the stack', { kind: 'stack', layers: LAYERS, withoutRate: true }, HIDDEN, true],
    ['the total', { ...summary, withoutRate: true }, OPEN, true],
    ['the thickest layer', { ...summary, withoutRate: true }, HIDDEN, true],
    ['a summary without either', { ...summary, layers: [], withoutRate: true }, HIDDEN, false],
  ])('says for %s when amounts are missing: %#', (_what, card, view, says) => {
    expect(cardText(card, view).lines.includes('Without amounts that have no exchange rate')).toBe(
      says,
    )
  })

  it('has no total when no amount could be converted', () => {
    const { lines } = cardText({ ...summary, total: null, withoutRate: true }, OPEN)
    expect(lines.join()).not.toMatch(/in all|\$/)
  })

  it('says up to which day the year before counts', () => {
    const through = '2025-12-24'
    const before = { year: '2025', count: 196, through }
    const flipped = {
      kind: 'flipped',
      count: 312,
      before,
      busiest: { month: '2026-08', count: 55 },
    } as const
    const risen = { name: 'Travel', difference: 1 }
    const year = { year: '2025', through, withoutRate: false }
    const changed = { kind: 'changed', ...year, risen, sunk: null } as const
    expect(cardText(flipped, HIDDEN).lines).toContain('By December 24, 2025, it was 196.')
    expect(cardText(changed, HIDDEN).lines).toContain('Compared with 2025, up to December 24')
  })

  it('says the place of a biggest one without a name', () => {
    const card = {
      kind: 'biggest',
      name: '',
      category: 'Travel',
      month: '2026-06',
      withoutRate: false,
    } as const
    expect(cardText({ ...card, amount: 100, currency: 'USD' }, OPEN).lines).toEqual([
      '$1.00',
      'It landed in June, in Travel.',
    ])
  })
})

// Every kind has to be here: a new card doesn't compile without one.
const SECRETS: Record<StoryCard['kind'], StoryCard> = {
  cover: {
    kind: 'cover',
    year: '2026',
    through: null,
    layers: [{ name: 'Travel', color: '#fff', amount: 987654 }],
  },
  flipped: {
    kind: 'flipped',
    count: 12,
    before: null,
    busiest: { month: '2026-08', count: 3 },
  },
  stack: {
    kind: 'stack',
    layers: [{ name: 'Travel', color: '#fff', amount: 987654 }],
    withoutRate: true,
  },
  regular: { kind: 'regular', name: 'SECRET-NAME', count: 5 },
  biggest: {
    kind: 'biggest',
    name: 'SECRET-NAME',
    category: 'Travel',
    month: '2026-06',
    amount: 987654,
    currency: 'USD',
    withoutRate: true,
  },
  quiet: { kind: 'quiet', days: 9, from: '2026-03', to: '2026-03' },
  changed: {
    kind: 'changed',
    year: '2025',
    through: null,
    risen: { name: 'Travel', difference: 987654 },
    sunk: { name: 'Meals', difference: -987654 },
    withoutRate: true,
  },
  steady: { kind: 'steady', count: 2, oldest: { name: 'SECRET-NAME', since: '2021-03-04' } },
  summary: {
    ...summary,
    total: 987654,
    layers: LAYERS.map((layer) => ({ ...layer, amount: 987654 })),
  },
}

describe('the words of a card', () => {
  it('shorten a name, so that the amount after it still fits', () => {
    const layers = [{ name: 'Long '.repeat(100), color: '#fff', amount: 90000 }]
    const [line] = cardText({ kind: 'stack', layers, withoutRate: false }, OPEN).lines
    expect(line).toMatch(/^Long Long .*… \$900\.00$/)
    expect(line.length).toBeLessThanOrEqual(50)
  })

  it('split a large count into thousands', () => {
    const busiest = { month: '2026-08', count: 1055 }
    const before = { year: '2025', count: 2345, through: null }
    expect(show({ kind: 'flipped', count: 12345, before, busiest }, HIDDEN)).toEqual([
      'I flipped 12,345 pancakes',
      'August was the busiest, with 1,055.',
      'In 2025 it was 2,345.',
    ])
  })
})

describe('a hidden card', () => {
  const all = (view: Partial<CardView>): string =>
    Object.values(SECRETS)
      .map((card): CardText => cardText(card, { ...HIDDEN, ...view }))
      .flatMap(({ title, lines }) => [title, ...lines])
      .join('\n')

  it('has no amount and no name in it, whatever it is', () => {
    expect(all({})).not.toMatch(/SECRET-NAME|9,?876|\$/)
  })

  it('shows only what is switched on', () => {
    expect(all({ names: true })).toContain('SECRET-NAME')
    expect(all({ names: true })).not.toContain('$')
    expect(all({ amounts: true })).toContain('$9,876.54')
    expect(all({ amounts: true })).not.toContain('SECRET-NAME')
  })
})

it('knows which cards name a category', () => {
  for (const card of Object.values(SECRETS)) {
    const { lines } = cardText(card, HIDDEN)
    expect(hasCategories(card), card.kind).toBe(/Travel|Meals/.test(lines.join()))
  }
})
