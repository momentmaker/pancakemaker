import { describe, it, expect } from 'vitest'
import { addMonths } from '@pancakemaker/ledger/month'
import { monthComparisonPeriod } from './reports.js'

describe('addMonths', () => {
  it('advances and rewinds within a year', () => {
    expect(addMonths('2026-06', 1)).toBe('2026-07')
    expect(addMonths('2026-06', -1)).toBe('2026-05')
  })

  it('rolls across year boundaries', () => {
    expect(addMonths('2026-12', 1)).toBe('2027-01')
    expect(addMonths('2026-01', -1)).toBe('2025-12')
  })

  it('is a no-op for delta 0 and round-trips +1 then -1', () => {
    expect(addMonths('2026-06', 0)).toBe('2026-06')
    expect(addMonths(addMonths('2026-06', 1), -1)).toBe('2026-06')
  })
})

it('uses the last available day when the previous month is shorter', () => {
  expect(monthComparisonPeriod('2026-03', new Date(2026, 2, 31))).toEqual({
    previousMonth: '2026-02',
    throughDay: 31,
    label: 'Mar 1–31 vs Feb 1–28',
  })
})
