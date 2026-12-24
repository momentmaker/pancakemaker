import { afterEach, describe, expect, it, vi } from 'vitest'
import type { LensExpenseRow } from '@pancakemaker/ledger/lenses'
import { formatLensRecap, makeRecapCard } from './lens-recap'
import { recordingContext } from './year-story/test-canvas'

const rows = [
  { date: '2026-03-05', amount: 2400, currency: 'CAD', description: 'Private merchant' },
  { date: '2026-03-04', amount: 650, currency: 'CAD', description: 'Another merchant' },
  { date: '2026-03-04', amount: 150, currency: 'USD', description: 'Secret' },
] as LensExpenseRow[]

describe('shareable Lens recap', () => {
  it('keeps currencies distinct and limits the default to dates and totals', () => {
    expect(formatLensRecap('Trip', rows, { daily: false, largest: false })).toBe(
      'Trip\n2026-03-04 to 2026-03-05\n\nTotal · CAD 30.50 · USD 1.50',
    )
  })

  it('adds optional daily amounts and the largest amount per currency without merchant details', () => {
    const recap = formatLensRecap('Trip', rows, { daily: true, largest: true })
    expect(recap).toContain('Largest expense in each currency · CAD 24.00 · USD 1.50')
    expect(recap).toContain('2026-03-04 · CAD 6.50 · USD 1.50\n2026-03-05 · CAD 24.00')
    expect(recap).not.toMatch(/merchant|Secret/)
  })
})

describe('the picture of a recap', () => {
  afterEach(() => vi.restoreAllMocks())

  it('breaks a long title between words', async () => {
    const { context, drawn } = recordingContext()
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(context as never)
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((done) => done(new Blob()))
    await makeRecapCard('Two weeks with old friends in the mountains\nTotal · CAD 30.50')
    expect(drawn.map(({ text }) => text)).toEqual([
      'Two weeks with old friends in the',
      'mountains',
      'Total · CAD 30.50',
    ])
  })
})
