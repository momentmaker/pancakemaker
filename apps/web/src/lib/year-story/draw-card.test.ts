import { describe, expect, it } from 'vitest'
import type { CardView } from './card-text.js'
import type { StoryCard } from './cards.js'
import { CARD_HEIGHT, CARD_MARGIN, CARD_WIDTH, drawCard } from './draw-card.js'
import { recordingContext, type DrawnText } from './test-canvas.js'

const LONG_NAMES: [string, string][] = [
  ['a long word', 'W'.repeat(500)],
  ['many words', 'Corner Cafe '.repeat(40)],
  ['emoji', '👨‍👩‍👧'.repeat(60)],
  ['right-to-left text', 'مقهى الزاوية '.repeat(40)],
]

const allCards = (name: string): StoryCard[] => {
  const layers = ['a', 'b', 'c', 'd', 'e'].map((letter) => ({
    name: letter + name,
    color: '#60a5fa',
    amount: 123456789,
  }))
  return [
    { kind: 'cover', year: '2026', through: '2026-12-24', layers },
    {
      kind: 'flipped',
      count: 12345,
      before: { year: '2025', count: 12345, through: '2025-09-30' },
      busiest: { month: '2026-09', count: 1234 },
    },
    { kind: 'stack', layers, withoutRate: true },
    { kind: 'regular', name, count: 365 },
    {
      kind: 'biggest',
      name,
      category: name,
      month: '2026-09',
      amount: 987654321,
      currency: 'JPY',
      withoutRate: true,
    },
    { kind: 'quiet', days: 120, from: '2026-05', to: '2026-09' },
    {
      kind: 'changed',
      year: '2025',
      through: '2025-09-30',
      risen: { name, difference: 123456789 },
      sunk: { name, difference: -123456789 },
      withoutRate: true,
    },
    { kind: 'steady', count: 40, oldest: { name, since: '2019-09-01' } },
    {
      kind: 'summary',
      year: '2026',
      count: 12345,
      total: 987654321,
      busiest: '2026-09',
      layers,
      regular: 365,
      quietDays: 120,
      withoutRate: true,
    },
  ]
}

const draw = (card: StoryCard, view: Partial<CardView> = {}): DrawnText[] => {
  const { context, drawn } = recordingContext()
  drawCard(context, card, {
    year: '2026',
    view: { amounts: true, names: true, voice: 'me', currency: 'USD', ...view },
  })
  expect(drawn.length).toBeGreaterThan(2)
  return drawn
}

describe('drawCard', () => {
  it.each(LONG_NAMES)('keeps %s inside the margins of every card', (_what, name) => {
    for (const card of allCards(name)) {
      for (const { text, x, y, width, size } of draw(card)) {
        const where = `${card.kind}: ${text}`
        expect(x, where).toBeGreaterThanOrEqual(CARD_MARGIN)
        expect(x + width, where).toBeLessThanOrEqual(CARD_WIDTH - CARD_MARGIN)
        expect(y, where).toBeGreaterThanOrEqual(CARD_MARGIN)
        expect(y + size, where).toBeLessThanOrEqual(CARD_HEIGHT - CARD_MARGIN)
      }
    }
  })

  it('never puts two texts on top of each other', () => {
    for (const card of allCards('W'.repeat(500))) {
      const rows = draw(card).sort((a, b) => a.y - b.y)
      rows.slice(1).forEach((row, index) => {
        const above = rows[index]
        const areBeside = above.y === row.y
        expect(areBeside || row.y >= above.y + above.size, `${card.kind}: ${row.text}`).toBe(true)
      })
    }
  })

  it('draws no name and no amount that is hidden', () => {
    const text = allCards('SECRET-NAME')
      .filter(({ kind }) => kind === 'regular' || kind === 'steady' || kind === 'summary')
      .flatMap((card) => draw(card, { names: false, amounts: false }))
      .map(({ text }) => text)
      .join('\n')
    expect(text).toContain('The steady batter')
    expect(text).not.toMatch(/(?<!Thickest layer: a)SECRET-NAME|\$|9,876/)
  })

  it('says which year a single card is about', () => {
    const texts = draw({ kind: 'quiet', days: 9, from: '2026-03', to: '2026-03' }).map(
      ({ text }) => text,
    )
    expect(texts).toContain('2026 in pancakes')
    expect(texts).toContain('pancakemaker.com')
  })

  it('says it once when that is the title', () => {
    const texts = draw({ kind: 'cover', year: '2026', through: null, layers: [] })
    expect(texts.filter(({ text }) => text === '2026 in pancakes')).toHaveLength(1)
  })
})
