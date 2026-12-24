import { afterEach, describe, expect, it, vi } from 'vitest'
import { findRate, getDailyRates, type DailyRates } from './daily-rates.js'

const TODAY = '2026-12-23'
const never = new AbortController().signal

function answerWith(body: string, status = 200) {
  return vi
    .spyOn(globalThis, 'fetch')
    .mockImplementation(() => Promise.resolve(new Response(body, { status })))
}

function hangUntilStopped() {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(
    (_url, options) =>
      new Promise((_resolve, reject) => {
        options!.signal!.addEventListener('abort', () => reject(new Error('stopped')))
      }),
  )
}

const yen = (date: string) => ({ currency: 'JPY', date })

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('getDailyRates', () => {
  it('asks once for every other currency, from some days before the first expense to the last', async () => {
    // #given
    const fetchMock = answerWith('{"rates":{}}')

    // #when
    await getDailyRates(
      'USD',
      [yen('2026-03-02'), { currency: 'EUR', date: '2026-06-01' }, yen('2026-04-01')],
      TODAY,
      never,
    )

    // #then
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      'https://api.frankfurter.dev/v1/2026-02-20..2026-06-01?base=USD&symbols=EUR,JPY',
    ])
  })

  it('starts before today when all expenses are dated later, as those days have no rates yet', async () => {
    // #given
    const fetchMock = answerWith('{"rates":{}}')

    // #when
    await getDailyRates('USD', [yen('2026-12-30')], TODAY, never)

    // #then
    expect(fetchMock.mock.calls[0][0]).toContain('/2026-12-13..2026-12-30?')
  })

  it('returns the rates with the newest day first', async () => {
    // #given
    answerWith('{"rates":{"2026-03-02":{"JPY":157.45},"2026-03-03":{"JPY":157.1}}}')

    // #then
    expect(await getDailyRates('USD', [yen('2026-03-02')], TODAY, never)).toEqual([
      ['2026-03-03', { JPY: 157.1 }],
      ['2026-03-02', { JPY: 157.45 }],
    ])
  })

  it('asks nothing when every expense is in the home currency', async () => {
    // #given
    const fetchMock = answerWith('{"rates":{}}')

    // #when
    const rates = await getDailyRates(
      'USD',
      [{ currency: 'USD', date: '2026-03-02' }],
      TODAY,
      never,
    )

    // #then
    expect([rates, fetchMock.mock.calls.length]).toEqual([[], 0])
  })

  it('returns no rates when the service has none of the currencies', async () => {
    // #given
    answerWith('{"message":"not found"}', 404)

    // #then
    expect(
      await getDailyRates('USD', [{ currency: 'TWD', date: '2026-03-02' }], TODAY, never),
    ).toEqual([])
  })

  it.each([
    ['the service is down', '{}', 503],
    ['the answer isn’t JSON', '<html>', 200],
    ['the answer has no rates', '{}', 200],
  ])('returns null when %s', async (_name, body, status) => {
    // #given
    answerWith(body, status)

    // #then
    expect(await getDailyRates('USD', [yen('2026-03-02')], TODAY, never)).toBeNull()
  })

  it('returns null without a connection', async () => {
    // #given
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('offline'))

    // #then
    expect(await getDailyRates('USD', [yen('2026-03-02')], TODAY, never)).toBeNull()
  })

  it('gives up on a service that doesn’t answer', async () => {
    // #given
    vi.useFakeTimers()
    hangUntilStopped()

    // #when
    const rates = getDailyRates('USD', [yen('2026-03-02')], TODAY, never)
    await vi.advanceTimersByTimeAsync(20_000)

    // #then
    expect(await rates).toBeNull()
  })

  it('stops when the person cancels', async () => {
    // #given
    const fetchMock = hangUntilStopped()
    const cancel = new AbortController()

    // #when
    const rates = getDailyRates('USD', [yen('2026-03-02')], TODAY, cancel.signal)
    cancel.abort()
    await rates

    // #then
    expect(fetchMock.mock.calls[0][1]!.signal!.aborted).toBe(true)
  })
})

describe('findRate', () => {
  const rates: DailyRates = [
    ['2026-03-03', { EUR: 0.87 }],
    ['2026-03-02', { JPY: 157.45, EUR: 0.86 }],
    ['2026-02-27', { JPY: 156.1, EUR: 0.85 }],
  ]

  it.each([
    ['the day itself', 'JPY', '2026-03-02', { rate: 157.45, date: '2026-03-02' }],
    ['Friday’s on a Sunday', 'JPY', '2026-03-01', { rate: 156.1, date: '2026-02-27' }],
    ['the newest for a date after today', 'EUR', '2026-12-31', { rate: 0.87, date: '2026-03-03' }],
    ['nothing before the first', 'EUR', '2026-02-26', null],
    ['nothing for a currency without rates', 'TWD', '2026-03-02', null],
    ['a rate that is 10 days old', 'JPY', '2026-03-12', { rate: 157.45, date: '2026-03-02' }],
    ['nothing once a currency has had no rates for longer', 'JPY', '2026-03-13', null],
  ])('uses %s', (_name, currency, date, expected) => {
    expect(findRate(rates, currency, date, '2026-03-13')).toEqual(expected)
  })

  it.each([0, null])('uses the day before when the service sends %s as a rate', (rate) => {
    // #given
    const answer = JSON.parse(`[["2026-03-03",{"JPY":${rate}}],["2026-03-02",{"JPY":157.45}]]`)

    // #then
    expect(findRate(answer as DailyRates, 'JPY', '2026-03-03', TODAY)).toEqual({
      rate: 157.45,
      date: '2026-03-02',
    })
  })
})
