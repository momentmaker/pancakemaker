import { describe, it, expect, vi, afterEach } from 'vitest'
import { generateAuthCode, isValidEmail } from './codes.js'

afterEach(() => {
  vi.restoreAllMocks()
})

function stubRandomValues(...values: number[]): void {
  const queue = [...values]
  vi.spyOn(globalThis.crypto, 'getRandomValues').mockImplementation(((array: Uint32Array) => {
    array[0] = queue.shift() ?? 0
    return array
  }) as typeof crypto.getRandomValues)
}

describe('generateAuthCode', () => {
  it('returns six digits every time', () => {
    // #given
    const codes = Array.from({ length: 500 }, () => generateAuthCode())

    // #then
    expect(codes.every((code) => /^\d{6}$/.test(code))).toBe(true)
  })

  it('pads small numbers with leading zeros', () => {
    // #given
    stubRandomValues(42)

    // #when
    const code = generateAuthCode()

    // #then
    expect(code).toBe('000042')
  })

  it('draws again instead of using a value that would favor some codes', () => {
    // #given
    stubRandomValues(4_294_967_295, 7)

    // #when
    const code = generateAuthCode()

    // #then
    expect(code).toBe('000007')
  })
})

describe('isValidEmail', () => {
  it('accepts an ordinary address', () => {
    expect(isValidEmail('you@example.com')).toBe(true)
  })

  it('rejects text without an @', () => {
    expect(isValidEmail('not-an-email')).toBe(false)
  })

  it('rejects an address with a space', () => {
    expect(isValidEmail('you @example.com')).toBe(false)
  })
})
