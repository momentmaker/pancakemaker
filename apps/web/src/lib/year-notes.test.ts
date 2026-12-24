import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  countChanges,
  getMadePack,
  hideClosing,
  hidePancakes,
  isClosingHidden,
  isPancakesHidden,
  moveYearNotes,
  rememberPack,
} from './year-notes.js'
import { testExpense, testReceipt } from './tax-pack/test-pack.js'

const WHOLE_YEAR = { from: '2026-01-01', to: '2026-12-31' }
const hotel = testExpense({ description: 'Example Hotel' })
const cafe = testExpense({ receipts: [testReceipt('r1')] })

beforeEach(() => {
  localStorage.clear()
  vi.useFakeTimers({ now: new Date('2027-01-12T10:00:00') })
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('a remembered pack', () => {
  it('knows its day and that nothing changed since', () => {
    rememberPack('user-1', WHOLE_YEAR, [hotel, cafe])
    const made = getMadePack('user-1', '2026')!
    expect([made.madeOn, countChanges(made, [cafe, hotel])]).toEqual(['2027-01-12', 0])
  })

  it('is replaced by a newer one', () => {
    rememberPack('user-1', WHOLE_YEAR, [hotel])
    rememberPack('user-1', WHOLE_YEAR, [hotel, cafe])
    expect(countChanges(getMadePack('user-1', '2026')!, [hotel, cafe])).toBe(0)
  })

  it.each([
    ['another person', 'user-2', '2026'],
    ['another year', 'user-1', '2025'],
  ])('isn’t that of %s', (_whose, userId, year) => {
    rememberPack('user-1', WHOLE_YEAR, [hotel])
    expect(getMadePack(userId, year)).toBeNull()
  })

  it.each([
    { from: '2026-01-01', to: '2026-12-30' },
    { from: '2026-02-01', to: '2026-12-31' },
    { from: '2025-01-01', to: '2026-12-31' },
  ])('isn’t one from $from to $to', (period) => {
    rememberPack('user-1', period, [hotel])
    expect([getMadePack('user-1', '2025'), getMadePack('user-1', '2026')]).toEqual([null, null])
  })

  it('is left out when the storage is full or broken', () => {
    vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
      throw new Error('full')
    })
    rememberPack('user-1', WHOLE_YEAR, [hotel])
    expect(getMadePack('user-1', '2026')).toBeNull()
    vi.spyOn(localStorage, 'getItem').mockReturnValue('{broken')
    expect(getMadePack('user-1', '2026')).toBeNull()
  })
})

it('moves the notes of a person to their new ID, and no others', () => {
  // #given
  rememberPack('local', WHOLE_YEAR, [hotel])
  hideClosing('local', '2026')
  hideClosing('local-2', '2025')

  // #when
  moveYearNotes('local', 'account')

  // #then
  expect([getMadePack('account', '2026')?.madeOn, isClosingHidden('account', '2026')]).toEqual([
    '2027-01-12',
    true,
  ])
  expect([getMadePack('local', '2026'), isClosingHidden('local', '2026')]).toEqual([null, false])
  expect([isClosingHidden('account', '2025'), isClosingHidden('local-2', '2025')]).toEqual([
    false,
    true,
  ])
})

it('hides the look back of one year, and keeps that for a new ID', () => {
  hidePancakes('local', '2026')
  expect([isPancakesHidden('local', '2026'), isClosingHidden('local', '2026')]).toEqual([
    true,
    false,
  ])
  moveYearNotes('local', 'account')
  expect([isPancakesHidden('local', '2026'), isPancakesHidden('account', '2026')]).toEqual([
    false,
    true,
  ])
})

describe('what changed since a pack', () => {
  it.each([
    ['an expense that was added', [hotel, cafe, testExpense()], 1],
    ['one that was removed', [hotel], 1],
    ['a new amount', [{ ...hotel, amount: 1 }, cafe], 1],
    ['a new name', [{ ...hotel, description: 'Hotel' }, cafe], 1],
    ['a new date', [{ ...hotel, date: '2026-03-03' }, cafe], 1],
    ['another category', [{ ...hotel, category: 'Travel' }, cafe], 1],
    ['a tag', [{ ...hotel, tags: '+no-receipt' }, cafe], 1],
    ['a receipt', [{ ...hotel, receipts: [testReceipt('r2')] }, cafe], 1],
    ['several at once', [{ ...hotel, amount: 1, tags: '+client' }, testExpense()], 3],
  ])('counts %s', (_what, now, count) => {
    rememberPack('user-1', WHOLE_YEAR, [hotel, cafe])
    expect(countChanges(getMadePack('user-1', '2026')!, now)).toBe(count)
  })
})
