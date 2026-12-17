import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import app from '../index.js'
import { createTestD1, type TestD1 } from '../test-d1.js'

const JWT_SECRET = 'test-secret-key-for-testing'

let d1: TestD1

beforeEach(() => {
  d1 = createTestD1()
})

async function verify(token: string): Promise<Response> {
  return app.request(
    '/auth/verify',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token }),
    },
    { DB: d1.db, JWT_SECRET },
  )
}

afterEach(() => {
  vi.restoreAllMocks()
})

async function post(
  path: string,
  body: unknown,
  options: { env?: Record<string, unknown>; jwt?: string } = {},
): Promise<Response> {
  return app.request(
    path,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(options.jwt ? { Authorization: `Bearer ${options.jwt}` } : {}),
      },
      body: JSON.stringify(body),
    },
    { DB: d1.db, JWT_SECRET, ...options.env },
  )
}

describe('POST /auth/verify', () => {
  it('signs both requests in to one new user when two verifications for a new email race', async () => {
    // #given
    d1.insertAuthToken({ id: 'tok-1', email: 'new@example.com', token: 'token-1' })
    d1.insertAuthToken({ id: 'tok-2', email: 'new@example.com', token: 'token-2' })

    // #when
    const responses = await Promise.all([verify('token-1'), verify('token-2')])

    // #then
    const statuses = responses.map((r) => r.status)
    const userIds = await Promise.all(
      responses.map(async (r) =>
        r.ok ? ((await r.json()) as { user: { id: string } }).user.id : null,
      ),
    )
    expect({ statuses, sameUser: userIds[0] !== null && userIds[0] === userIds[1] }).toEqual({
      statuses: [200, 200],
      sameUser: true,
    })
  })
})

describe('POST /auth/magic-link without email set up', () => {
  it('tells the app that email sign-in is not set up', async () => {
    // #when
    const res = await post('/auth/magic-link', { email: 'you@example.com' })

    // #then
    expect({ status: res.status, body: await res.json() }).toEqual({
      status: 503,
      body: { error: 'Email sign-in is not set up on this server', code: 'email_not_configured' },
    })
  })

  it('creates no sign-in code', async () => {
    // #when
    await post('/auth/magic-link', { email: 'you@example.com' })

    // #then
    expect(d1.authTokenCount()).toBe(0)
  })
})

describe('POST /auth/magic-link with email set up', () => {
  it('sends sign-in emails from EMAIL_FROM', async () => {
    // #given
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(JSON.stringify({ id: 'email-1' }), { status: 200 }))

    // #when
    await post(
      '/auth/magic-link',
      { email: 'you@example.com' },
      { env: { RESEND_API_KEY: 're_test', EMAIL_FROM: 'Family Ledger <ledger@example.org>' } },
    )

    // #then
    const sent = JSON.parse(String(fetchSpy.mock.calls[0][1]?.body)) as { from: string }
    expect(sent.from).toBe('Family Ledger <ledger@example.org>')
  })

  it('names EMAIL_FROM when the Resend key is set without a sender', async () => {
    // #when
    const res = await post(
      '/auth/magic-link',
      { email: 'you@example.com' },
      { env: { RESEND_API_KEY: 're_test' } },
    )

    // #then
    const body = (await res.json()) as { error: string }
    expect({ status: res.status, namesSetting: body.error.includes('EMAIL_FROM') }).toEqual({
      status: 500,
      namesSetting: true,
    })
  })
})

describe('POST /auth/verify-code attempt limit', () => {
  const email = 'you@example.com'

  async function guess(code: string, who = email): Promise<Response> {
    return post('/auth/verify-code', { email: who, code })
  }

  async function guessWrong(times: number): Promise<void> {
    for (let i = 0; i < times; i++) {
      await guess('000000')
    }
  }

  it('refuses the right code after five wrong guesses', async () => {
    // #given
    d1.insertAuthToken({ id: 'tok-1', email, token: 'link-1', code: '123456' })
    await guessWrong(5)

    // #when
    const res = await guess('123456')

    // #then
    expect({ status: res.status, body: await res.json() }).toEqual({
      status: 401,
      body: { error: 'Too many attempts. Request a new code.' },
    })
  })

  it('still accepts the right code after four wrong guesses', async () => {
    // #given
    d1.insertAuthToken({ id: 'tok-1', email, token: 'link-1', code: '123456' })
    await guessWrong(4)

    // #when
    const res = await guess('123456')

    // #then
    expect(res.status).toBe(200)
  })

  it('counts wrong guesses against every outstanding code for the email', async () => {
    // #given
    d1.insertAuthToken({ id: 'tok-1', email, token: 'link-1', code: '111111' })
    d1.insertAuthToken({ id: 'tok-2', email, token: 'link-2', code: '222222' })
    await guessWrong(5)

    // #when
    const res = await guess('222222')

    // #then
    expect(res.status).toBe(401)
  })

  it('calls the code invalid when the email has no outstanding codes', async () => {
    // #when
    const res = await guess('123456', 'nobody@example.com')

    // #then
    expect(await res.json()).toEqual({ error: 'Invalid code' })
  })
})
