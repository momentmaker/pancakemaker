import { inspect } from 'node:util'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { sign, decode } from 'hono/jwt'
import app from '../index.js'
import { createTestD1, interruptTokenLookup, type TestD1 } from '../test-d1.js'

const JWT_SECRET = 'test-secret-key-for-testing'
const NINETY_DAYS_SECONDS = 90 * 24 * 60 * 60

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

function captureErrors(): () => string {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  return () =>
    log.mock.calls
      .flat()
      .map((value) => inspect(value))
      .join('\n')
}

async function post(
  path: string,
  body: unknown,
  options: { env?: Record<string, unknown>; jwt?: string; ip?: string } = {},
): Promise<Response> {
  return app.request(
    path,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(options.jwt ? { Authorization: `Bearer ${options.jwt}` } : {}),
        ...(options.ip ? { 'CF-Connecting-IP': options.ip } : {}),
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

describe('POST /auth/verify when the new user can’t be found', () => {
  it('fails with an error that doesn’t name the email', async () => {
    // #given
    const logged = captureErrors()
    d1.insertAuthToken({ id: 'tok-1', email: 'a@example.com', token: 'token-1' })
    const DB = {
      ...d1.db,
      prepare: (sql: string) =>
        d1.db.prepare(sql.startsWith('SELECT id, email, base_currency') ? `${sql} AND 0` : sql),
    }

    // #when
    const res = await post('/auth/verify', { token: 'token-1' }, { env: { DB } })

    // #then
    expect(res.status).toBe(500)
    expect(logged()).toContain('User missing after insert')
    expect(logged()).not.toContain('a@example.com')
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

describe('sign-in emails', () => {
  const email = 'you@example.com'
  const EMAIL_ENV = { RESEND_API_KEY: 're_test', EMAIL_FROM: 'Ledger <ledger@example.org>' }

  const requestEmail = (to = email): Promise<Response> =>
    post('/auth/magic-link', { email: to }, { env: EMAIL_ENV })

  function codeIn(init: RequestInit | undefined): string {
    const { html } = JSON.parse(String(init?.body)) as { html: string }
    return html.match(/>(\d{6})</)![1]
  }

  function captureCodes(): string[] {
    const codes: string[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      codes.push(codeIn(init))
      return Response.json({ id: 'email-1' })
    })
    return codes
  }

  it('stop after five unused codes, and say why', async () => {
    // #given
    captureCodes()
    for (let i = 0; i < 5; i++) await requestEmail()

    // #when
    const res = await requestEmail()

    // #then
    expect({ status: res.status, body: await res.json() }).toEqual({
      status: 429,
      body: {
        error:
          'Too many sign-in codes requested. Open the link in your latest email, or try again in 15 minutes.',
      },
    })
    expect(fetch).toHaveBeenCalledTimes(5)
  })

  it('stay within the limit when requests arrive at once', async () => {
    // #given
    captureCodes()

    // #when
    await Promise.all(Array.from({ length: 12 }, () => requestEmail()))

    // #then
    expect(d1.authTokenCount()).toBe(5)
  })

  it('keep an earlier code working after a newer one is requested', async () => {
    // #given
    const codes = captureCodes()
    await requestEmail()
    await requestEmail()

    // #when
    const res = await post('/auth/verify-code', { email, code: codes[0] })

    // #then
    expect(res.status).toBe(200)
  })

  it('do not count expired codes or codes for other addresses', async () => {
    // #given
    captureCodes()
    for (let i = 0; i < 5; i++) {
      d1.insertAuthToken({
        id: `old-${i}`,
        email,
        token: `old-link-${i}`,
        expiresAt: '2026-01-01T00:15:00.000Z',
      })
      await requestEmail('someone-else@example.com')
    }

    // #when
    const res = await requestEmail()

    // #then
    expect(res.status).toBe(200)
  })

  it('say “Or enter this code”, because the code works in more than one place', async () => {
    // #given
    captureCodes()

    // #when
    await requestEmail()

    // #then
    const { html } = JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]?.body)) as { html: string }
    expect(html).toContain('>Or enter this code:<')
  })

  it('fail with only the provider’s status in the error', async () => {
    // #given
    const logged = captureErrors()
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(`${email} is not verified`, { status: 422 }),
    )

    // #when
    const res = await requestEmail()

    // #then
    expect(res.status).toBe(500)
    expect(logged()).toContain('Resend API error (422)')
    expect(logged()).not.toContain(email)
    expect(logged()).not.toContain('is not verified')
  })

  it('leave no code behind when sending fails', async () => {
    // #given
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('', { status: 500 }))

    // #when
    const res = await requestEmail()

    // #then
    expect(res.status).toBe(500)
    expect(d1.authTokenCount()).toBe(0)
  })

  it('carry a code that starts working once the email is sent', async () => {
    // #given
    let code = ''
    let early: Response | undefined
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      code = codeIn(init)
      early = await post('/auth/verify-code', { email, code })
      return Response.json({ id: 'email-1' })
    })
    await requestEmail()

    // #when
    const res = await post('/auth/verify-code', { email, code })

    // #then
    expect([early?.status, res.status]).toEqual([401, 200])
  })
})

describe('the sign-in rate limit', () => {
  const ip = '192.0.2.10'
  const body = { email: 'you@example.com', code: '123456' }

  it.each(['/auth/magic-link', '/auth/verify-code'])('refuses %s when it is over', async (path) => {
    // #given
    const limit = vi.fn(async () => ({ success: false }))

    // #when
    const res = await post(path, body, { ip, env: { SIGN_IN_LIMITER: { limit } } })

    // #then
    expect({ status: res.status, body: await res.json() }).toEqual({
      status: 429,
      body: { error: 'Too many tries. Wait a minute, then try again.' },
    })
    expect(limit).toHaveBeenCalledWith({ key: `${path}:${ip}` })
  })

  it('lets requests through while there is room', async () => {
    // #given
    d1.insertAuthToken({ id: 'tok-1', email: body.email, token: 'link-1', code: body.code })
    const limit = vi.fn(async () => ({ success: true }))

    // #when
    const res = await post('/auth/verify-code', body, { ip, env: { SIGN_IN_LIMITER: { limit } } })

    // #then
    expect(res.status).toBe(200)
  })

  it('is skipped on a server without the binding', async () => {
    // #given
    d1.insertAuthToken({ id: 'tok-1', email: body.email, token: 'link-1', code: body.code })

    // #when
    const res = await post('/auth/verify-code', body, { ip })

    // #then
    expect(res.status).toBe(200)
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

describe('POST /auth/device-code', () => {
  interface SignedIn {
    token: string
    user: { id: string }
  }

  async function signIn(email: string): Promise<SignedIn> {
    d1.insertAuthToken({ id: `tok-${email}`, email, token: `link-${email}` })
    return (await verify(`link-${email}`)).json() as Promise<SignedIn>
  }

  async function requestDeviceCode(jwt: string): Promise<{ email: string; code: string }> {
    return (await post('/auth/device-code', {}, { jwt })).json() as Promise<{
      email: string
      code: string
    }>
  }

  it('rejects requests without a sign-in token', async () => {
    // #when
    const res = await post('/auth/device-code', {})

    // #then
    expect(res.status).toBe(401)
  })

  it('signs a new device in as the same user', async () => {
    // #given
    const first = await signIn('you@example.com')
    const device = await requestDeviceCode(first.token)

    // #when
    const res = await post('/auth/verify-code', { email: device.email, code: device.code })

    // #then
    const second = (await res.json()) as SignedIn
    expect(second.user.id).toBe(first.user.id)
  })

  it('keeps an earlier device code working after a newer one is requested', async () => {
    // #given
    const first = await signIn('you@example.com')
    const earlier = await requestDeviceCode(first.token)
    await requestDeviceCode(first.token)

    // #when
    const res = await post('/auth/verify-code', { email: earlier.email, code: earlier.code })

    // #then
    expect(res.status).toBe(200)
  })

  it('still works when every emailed code is unused', async () => {
    // #given
    const first = await signIn('you@example.com')
    for (let i = 0; i < 5; i++) {
      d1.insertAuthToken({
        id: `tok-${i}`,
        email: 'you@example.com',
        token: `link-${i}`,
        code: `10000${i}`,
      })
    }

    // #when
    const res = await post('/auth/device-code', {}, { jwt: first.token })

    // #then
    expect(res.status).toBe(200)
  })

  it('stops after ten unused codes', async () => {
    // #given
    const first = await signIn('you@example.com')
    for (let i = 0; i < 10; i++) await requestDeviceCode(first.token)

    // #when
    const res = await post('/auth/device-code', {}, { jwt: first.token })

    // #then
    expect(res.status).toBe(429)
  })

  it('returns 404 when the signed-in user no longer exists', async () => {
    // #given
    const now = Math.floor(Date.now() / 1000)
    const jwt = await sign({ sub: 'ghost', iat: now, exp: now + 3600 }, JWT_SECRET)

    // #when
    const res = await post('/auth/device-code', {}, { jwt })

    // #then
    expect({ status: res.status, body: await res.json() }).toEqual({
      status: 404,
      body: { error: 'User not found' },
    })
  })
})

describe('POST /auth/verify-code under concurrent guesses', () => {
  it('still locks the code when many guesses arrive at once', async () => {
    // #given
    const email = 'you@example.com'
    d1.insertAuthToken({ id: 'tok-1', email, token: 'link-1', code: '123456' })
    const wrongGuesses = Array.from({ length: 20 }, () =>
      post('/auth/verify-code', { email, code: '000000' }),
    )

    // #when
    const responses = await Promise.all([
      ...wrongGuesses,
      post('/auth/verify-code', { email, code: '123456' }),
    ])

    // #then
    expect(responses[responses.length - 1].status).toBe(401)
  })
})

describe('sign-in tokens', () => {
  async function signIn(email: string): Promise<string> {
    d1.insertAuthToken({ id: `tok-${email}`, email, token: `link-${email}` })
    const body = (await (await verify(`link-${email}`)).json()) as { token: string }
    return body.token
  }

  async function refresh(jwt?: string): Promise<Response> {
    return post('/auth/refresh', {}, { jwt })
  }

  async function signedToken(sub: string, secondsLeft: number): Promise<string> {
    const now = Math.floor(Date.now() / 1000)
    return sign({ sub, iat: now - 60, exp: now + secondsLeft }, JWT_SECRET)
  }

  it('last 90 days from sign-in', async () => {
    // #given
    const token = await signIn('you@example.com')

    // #when
    const { payload } = decode(token)

    // #then
    expect(Number(payload.exp) - Number(payload.iat)).toBe(NINETY_DAYS_SECONDS)
  })

  it('renew into a token for the same account', async () => {
    // #given
    const token = await signIn('you@example.com')
    const renewed = (await (await refresh(token)).json()) as { token: string }

    // #when
    const res = await post('/auth/device-code', {}, { jwt: renewed.token })

    // #then
    expect(((await res.json()) as { email: string }).email).toBe('you@example.com')
  })

  it('start a fresh 90 days when renewed', async () => {
    // #given
    await signIn('you@example.com')
    const user = (await d1.db
      .prepare('SELECT id FROM users WHERE email = ?')
      .bind('you@example.com')
      .first()) as { id: string }
    const nearlyExpired = await signedToken(user.id, 60)
    const before = Math.floor(Date.now() / 1000)

    // #when
    const renewed = (await (await refresh(nearlyExpired)).json()) as { token: string }

    // #then
    expect(Number(decode(renewed.token).payload.exp)).toBeGreaterThanOrEqual(
      before + NINETY_DAYS_SECONDS,
    )
  })

  it('do not renew without a sign-in token', async () => {
    // #when
    const res = await refresh()

    // #then
    expect(res.status).toBe(401)
  })

  it('do not renew once expired', async () => {
    // #given
    await signIn('you@example.com')
    const expired = await signedToken('any-user', -60)

    // #when
    const res = await refresh(expired)

    // #then
    expect(res.status).toBe(401)
  })

  it('do not renew for an account that no longer exists', async () => {
    // #given
    const ghost = await signedToken('ghost', 3600)

    // #when
    const res = await refresh(ghost)

    // #then
    expect({ status: res.status, body: await res.json() }).toEqual({
      status: 401,
      body: { error: 'User not found' },
    })
  })
})

describe('one sign-in email used twice at once', () => {
  const email = 'you@example.com'
  const code = '123456'
  const useLink = () => verify('token-1')
  const useCode = () => post('/auth/verify-code', { email, code })

  it.each([
    ['the link twice', useLink, useLink],
    ['the code twice', useCode, useCode],
  ])('signs in only once with %s', async (_what, first, second) => {
    // #given
    d1.insertAuthToken({ id: 'tok-1', email, token: 'token-1', code })

    // #when
    const responses = await Promise.all([first(), second()])

    // #then
    const refused = responses.filter((res) => res.status !== 200)
    expect(await Promise.all(refused.map(async (res) => [res.status, await res.json()]))).toEqual([
      [401, { error: 'Token already used' }],
    ])
  })

  it('refuses the code when the link is used while it is being checked', async () => {
    // #given
    d1.insertAuthToken({ id: 'tok-1', email, token: 'token-1', code })
    const db = interruptTokenLookup(d1.db, useLink)

    // #when
    const res = await post('/auth/verify-code', { email, code }, { env: { DB: db } })

    // #then
    expect([res.status, await res.json()]).toEqual([401, { error: 'Token already used' }])
  })
})
