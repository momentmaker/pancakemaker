import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { LeftOutRoute } from '../lib/year-comparison.js'
import { YearComparisonNotes } from './YearComparisonNotes.js'

afterEach(cleanup)

const show = (leftOut: Partial<LeftOutRoute>, through: string | null): void => {
  const comparison = {
    compared: [],
    leftOut: [{ route: 'personal' as const, year: '2026', months: 0, ...leftOut }],
    percent: null,
    earlierMonths: null,
    categories: [],
    unconverted: [],
  }
  render(
    <YearComparisonNotes
      comparison={comparison}
      year="2026"
      through={through}
      firstMonths={{}}
      onShowOnly={() => {}}
    />,
  )
}

describe('YearComparisonNotes', () => {
  it.each([
    [0, null, '2026 has no expenses there.'],
    [1, null, '2026 has expenses in only 1 month.'],
    [0, 'Feb 10', '2026 has no expenses there up to Feb 10.'],
    [2, 'Feb 10', '2026 has expenses in only 2 months up to Feb 10.'],
  ])('says why with %i months, counted through %s', (months, through, reason) => {
    show({ months }, through)
    expect(screen.getByText(`Personal isn’t compared, because ${reason}`)).toBeTruthy()
  })
})
