import { afterEach, expect, it, vi } from 'vitest'
import { getRatesOn } from './receipt-rates.js'

afterEach(() => {
  vi.restoreAllMocks()
})

it('asks for the receipt’s date', async () => {
  // #given
  const fetchMock = vi
    .spyOn(globalThis, 'fetch')
    .mockResolvedValue(new Response('{"rates":{"USD":0.0065}}'))

  // #when
  const rates = await getRatesOn('2026-03-04', 'JPY')

  // #then
  expect(rates.get('USD')).toBe(0.0065)
  expect(fetchMock.mock.calls[0][0]).toBe('https://api.frankfurter.dev/v1/2026-03-04?base=JPY')
})

it.each([
  ['the service is down', () => Promise.reject(new TypeError('offline'))],
  ['the currency isn’t covered', () => Promise.resolve(new Response('{}', { status: 404 }))],
])('returns no rates when %s', async (_name, respond) => {
  // #given
  vi.spyOn(globalThis, 'fetch').mockImplementation(respond)

  // #then
  expect((await getRatesOn('2026-03-04', 'XXX')).size).toBe(0)
})
