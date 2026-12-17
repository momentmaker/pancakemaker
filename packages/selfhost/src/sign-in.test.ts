import { describe, it, expect } from 'vitest'
import { createSignInLink, escapeSqlString } from './sign-in.js'
import { FakeWrangler } from './test-fakes.js'

const NOW = new Date('2026-12-16T12:00:00.000Z')
const INPUT = { databaseName: 'pancakemaker', appUrl: 'https://ledger.example.com' }

function makeLink(wrangler: FakeWrangler, email: string) {
  return createSignInLink({ wrangler, now: () => NOW }, { ...INPUT, email })
}

describe('escapeSqlString', () => {
  it('doubles single quotes', () => {
    expect(escapeSqlString("o'brien")).toBe("'o''brien'")
  })
})

describe('createSignInLink', () => {
  it('returns a link on the app address', async () => {
    // #when
    const link = await makeLink(new FakeWrangler(), 'you@example.com')

    // #then
    expect(link.url.startsWith('https://ledger.example.com/auth/verify?token=')).toBe(true)
  })

  it('stores the email trimmed and lowercased so sign-in matches it', async () => {
    // #given
    const wrangler = new FakeWrangler()

    // #when
    await makeLink(wrangler, '  You@Example.com ')

    // #then
    expect(wrangler.executedSql[0]).toContain("'you@example.com'")
  })

  it('lasts sixty minutes', async () => {
    // #when
    const link = await makeLink(new FakeWrangler(), 'you@example.com')

    // #then
    expect(link.expiresAt).toBe('2026-12-16T13:00:00.000Z')
  })

  it('rejects an invalid email', async () => {
    await expect(makeLink(new FakeWrangler(), 'not-an-email')).rejects.toThrow('not a valid email')
  })

  it('touches nothing when the email is invalid', async () => {
    // #given
    const wrangler = new FakeWrangler()

    // #when
    await makeLink(wrangler, 'not-an-email').catch(() => undefined)

    // #then
    expect(wrangler.executedSql).toEqual([])
  })
})
