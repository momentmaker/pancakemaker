import { runInNewContext } from 'node:vm'
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import {
  AuthorizationError,
  CimdFetchError,
  type AuthRequest,
  type ConsentDescription,
} from '@cloudflare/workers-oauth-provider'
import app from '../index.js'
import { listConnections } from '../ai/connections.js'
import { createAuthToken, MAX_UNUSED, TOKEN_EXPIRY_MINUTES } from '../lib/auth-code.js'
import { createTestD1, interruptTokenLookup, type TestD1 } from '../test-d1.js'

const EMAIL = 'a@example.com'
const USER_ID = 'user-1'
const CODE = '123456'
const QUERY = '?client_id=client-1&state=state-1&scope=read'
const NO_MATCH = 'That email and code don’t match. Check both, or get a new code.'
const SEND_FAILED = 'The code couldn’t be sent. Try again in a minute.'
const CODE_SENT = 'A code is on its way. It works only if that email has a Pancakemaker account.'
const TOO_MANY_CODES =
  'Too many sign-in codes requested. Open the link in your latest email, or try again in 15 minutes.'
const JUST_STARTED = 'Go on only if you just started connecting an AI app yourself.'
const EMAIL_ENV = { RESEND_API_KEY: 're_test', EMAIL_FROM: 'Ledger <ledger@example.org>' }

const CLIENT: ConsentDescription = {
  clientId: 'client-1',
  clientName: 'Example AI',
  redirectUri: 'https://ai.example.com/callback',
  redirectHost: 'ai.example.com',
  redirectIsLoopback: false,
  scope: ['read'],
}

function createFakeOAuth(details: Partial<ConsentDescription> = {}) {
  const open = new Map<string, AuthRequest>()
  let opened = 0

  const take = (handle: string): AuthRequest => {
    const request = open.get(handle)
    if (!request) {
      throw new AuthorizationError('invalid_request', {
        description: 'This authorization expired or was already used; start again',
      })
    }
    open.delete(handle)
    return request
  }

  return {
    parseAuthRequest: vi.fn(async (request: Request): Promise<AuthRequest> => {
      const query = new URL(request.url).searchParams
      if (query.get('client_id') !== 'client-1') {
        throw new AuthorizationError('invalid_request', { description: 'Invalid client_id' })
      }
      return {
        responseType: 'code',
        clientId: 'client-1',
        redirectUri: CLIENT.redirectUri,
        scope: ['read'],
        state: query.get('state') ?? '',
      }
    }),
    describeConsent: vi.fn(async (_request: AuthRequest) => ({ ...CLIENT, ...details })),
    beginConsent: vi.fn(async (request: AuthRequest) => {
      const handle = `handle-${++opened}`
      open.set(handle, request)
      return {
        handle,
        headers: new Headers({
          'Set-Cookie': `__Host-oauth-consent-${opened}=secret; Path=/; Secure; HttpOnly`,
          'Cache-Control': 'no-store',
          'Content-Security-Policy': "frame-ancestors 'none'",
          'X-Frame-Options': 'DENY',
        }),
      }
    }),
    approveConsent: vi.fn(
      async (_request: Request, handle: string, options: { scope: string[] }) => ({
        request: { ...take(handle), scope: options.scope },
        headers: new Headers({ 'Set-Cookie': '__Host-oauth-consent-1=; Max-Age=0' }),
      }),
    ),
    denyConsent: vi.fn(async (_request: Request, handle: string) => {
      const request = take(handle)
      const redirectTo = `${request.redirectUri}?error=access_denied&state=${request.state}`
      return { request, redirectTo, headers: new Headers({ Location: redirectTo }) }
    }),
    completeAuthorization: vi.fn(async ({ request }: { request: AuthRequest }) => ({
      redirectTo: `${request.redirectUri}?code=grant-code&state=${request.state}`,
    })),
  }
}

let d1: TestD1
let oauth: ReturnType<typeof createFakeOAuth>

beforeEach(async () => {
  d1 = createTestD1()
  oauth = createFakeOAuth()
  await d1.db
    .prepare('INSERT INTO users (id, email, created_at, updated_at) VALUES (?, ?, ?, ?)')
    .bind(USER_ID, EMAIL, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')
    .run()
})

afterEach(() => {
  vi.restoreAllMocks()
})

function send(path: string, init: RequestInit, env: Record<string, unknown> = {}) {
  return app.request(path, init, {
    DB: d1.db,
    JWT_SECRET: 'test-secret-key-for-testing',
    APP_URL: 'https://app.example.com',
    OAUTH_PROVIDER: oauth,
    ...env,
  })
}

const openPage = (env?: Record<string, unknown>, query = QUERY) =>
  send(`/authorize${query}`, {}, env)

function submit(
  fields: Record<string, string>,
  options: { env?: Record<string, unknown>; ip?: string } = {},
) {
  return send(
    '/authorize',
    {
      method: 'POST',
      headers: options.ip ? { 'CF-Connecting-IP': options.ip } : {},
      body: new URLSearchParams({ handle: 'handle-1', query: QUERY, ...fields }),
    },
    options.env,
  )
}

const connect = (fields: Record<string, string> = {}) =>
  submit({ decision: 'connect', email: EMAIL, code: CODE, access: 'read', ...fields })

const verifyCode = (code: string, email = EMAIL, env?: Record<string, unknown>) =>
  send(
    '/auth/verify-code',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, code }),
    },
    env,
  )

const answer = async (res: Response) => ({
  status: res.status,
  body: (await res.text())
    .replace(/nonce="[^"]+"/g, '')
    .replace(/handle-\d+/, '')
    .replace(/value="[ab]@example.com"/, ''),
})

const addCode = (options: { email?: string; code?: string; expiresAt?: string } = {}) => {
  const id = crypto.randomUUID()
  d1.insertAuthToken({ id, token: id, email: EMAIL, code: CODE, ...options })
}

const connections = () => listConnections(d1.db, USER_ID, new Date())

const userCount = async () =>
  (await d1.db.prepare('SELECT COUNT(*) AS n FROM users').bind().first<{ n: number }>())?.n

const checkedAccess = (page: string) =>
  [...page.matchAll(/<input[^>]*type="radio"[^>]*>/g)]
    .map(([input]) => input)
    .filter((input) => /\schecked/.test(input))
    .map((input) => input.match(/value="(\w+)"/)?.[1])

const scriptsIn = (page: string) =>
  [...page.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map((match) => match[1])

const handleIn = (page: string) => page.match(/name="handle" value="([^"]*)"/)?.[1]

describe('GET /authorize', () => {
  it('names the app in the title and the heading', async () => {
    // #when
    const page = await (await openPage()).text()

    // #then
    expect(page).toContain('<title>Connect Example AI to Pancakemaker?</title>')
    expect(page).toMatch(/<h1>\s*Connect <bdi>Example AI<\/bdi> to Pancakemaker\?\s*<\/h1>/)
  })

  it('shows everything the app says about itself as text', async () => {
    // #given
    const plainScripts = scriptsIn(await (await openPage()).text())
    const attack = '"><script>alert(1)</script>'
    oauth = createFakeOAuth({
      clientName: attack,
      clientDomain: attack,
      redirectHost: attack,
    })

    // #when
    const page = await (await openPage()).text()

    // #then
    expect(page.match(/<script/g)).toHaveLength(1)
    expect(scriptsIn(page)).toEqual(plainScripts)
    expect(page).toContain('&lt;script&gt;')
  })

  it('drops invisible and text-reversing characters from the name', async () => {
    // #given
    oauth = createFakeOAuth({ clientName: 'Exam\u202Eple\u200B AI\n' })

    // #when
    const page = await (await openPage()).text()

    // #then
    expect(page).toContain('Connect Example AI to Pancakemaker?')
  })

  it('shortens a very long name', async () => {
    // #given
    oauth = createFakeOAuth({ clientName: 'x'.repeat(5000) })

    // #when
    const page = await (await openPage()).text()

    // #then
    expect(page).toContain(`Connect ${'x'.repeat(99)}… to Pancakemaker?`)
  })

  it('says a name is not verified unless the app proved its domain', async () => {
    // #when
    const page = await (await openPage()).text()

    // #then
    expect(page).toContain(
      'This name isn’t verified. Go on only if you just started connecting an AI app yourself.',
    )
    expect(page).not.toContain('Verified as')
  })

  it('shows the domain of a verified app', async () => {
    // #given
    oauth = createFakeOAuth({ clientDomain: 'ai.example.com' })

    // #when
    const page = await (await openPage()).text()

    // #then
    expect(page).toContain('Verified as <strong>ai.example.com</strong>.')
    expect(page).not.toContain('isn’t verified')
  })

  it('shows the host access is sent to', async () => {
    // #when
    const page = await (await openPage()).text()

    // #then
    expect(page).toContain('Access will be sent to <strong>ai.example.com</strong>.')
  })

  it('says when access is sent to an app on this computer', async () => {
    // #given
    oauth = createFakeOAuth({ redirectHost: '127.0.0.1', redirectIsLoopback: true })

    // #when
    const page = await (await openPage()).text()

    // #then
    expect(page).toContain('Access will be sent to an app on this computer.')
    expect(page).not.toContain('127.0.0.1')
  })

  it('also warns when a verified app gets access on this computer', async () => {
    // #given
    oauth = createFakeOAuth({
      clientDomain: 'ai.example.com',
      redirectHost: 'localhost',
      redirectIsLoopback: true,
    })

    // #when
    const page = await (await openPage()).text()

    // #then
    expect(page).toContain('Verified as <strong>ai.example.com</strong>.')
    expect(page).toMatch(new RegExp(`<p class="warning">\\s*${JUST_STARTED}`))
    expect(page).not.toContain('isn’t verified')
  })

  it.each([
    ['an unverified app on this computer', { redirectIsLoopback: true }, 1],
    ['a verified app elsewhere', { clientDomain: 'ai.example.com' }, 0],
  ])('gives %s the right number of warnings', async (_app, details, warnings) => {
    // #given
    oauth = createFakeOAuth(details)

    // #when
    const page = await (await openPage()).text()

    // #then
    expect(page.split(JUST_STARTED)).toHaveLength(warnings + 1)
  })

  it('selects read only, whatever the app asked for', async () => {
    // #given
    oauth = createFakeOAuth({ scope: ['read', 'edit'] })

    // #when
    const page = await (await openPage()).text()

    // #then
    expect(checkedAccess(page)).toEqual(['read'])
  })

  it('makes Connect the button that Enter presses', async () => {
    // #when
    const page = await (await openPage(EMAIL_ENV)).text()

    // #then
    expect([...page.matchAll(/name="decision" value="(\w+)"/g)].map((match) => match[1])).toEqual([
      'connect',
      'cancel',
      'email',
    ])
  })

  it('keeps the library’s headers and adds its own', async () => {
    // #when
    const res = await openPage()

    // #then
    const page = await res.text()
    const nonce = page.match(/<style nonce="([^"]+)"/)?.[1]
    expect(Object.fromEntries(res.headers)).toMatchObject({
      'content-type': 'text/html; charset=UTF-8',
      'set-cookie': '__Host-oauth-consent-1=secret; Path=/; Secure; HttpOnly',
      'x-frame-options': 'DENY',
      'cache-control': 'no-store',
      'referrer-policy': 'no-referrer',
      'content-security-policy': `frame-ancestors 'none', default-src 'none'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; frame-ancestors 'none'; base-uri 'none'`,
    })
    expect(page).toContain(`<script nonce="${nonce}">`)
  })

  it('uses a new nonce each time', async () => {
    // #when
    const [first, second] = [await openPage(), await openPage()]

    // #then
    expect(first.headers.get('Content-Security-Policy')).not.toBe(
      second.headers.get('Content-Security-Policy'),
    )
  })

  it('shows an error without redirecting when the request is bad', async () => {
    // #when
    const res = await openPage({}, '?client_id=unknown&redirect_uri=https://evil.example.com')

    // #then
    const page = await res.text()
    expect({ status: res.status, location: res.headers.get('Location') }).toEqual({
      status: 400,
      location: null,
    })
    expect(page).toContain('start again from your AI app')
    expect(page).not.toContain('client_id')
  })

  it('does not redirect even when the library offers a redirect', async () => {
    // #given
    oauth.parseAuthRequest.mockRejectedValue(
      new AuthorizationError('invalid_request', {
        description: 'PKCE is required',
        redirectUri: CLIENT.redirectUri,
      }),
    )

    // #when
    const res = await openPage()

    // #then
    expect([res.status, res.headers.get('Location')]).toEqual([400, null])
  })

  it('shows the same error when the app’s details can’t be loaded', async () => {
    // #given
    oauth.describeConsent.mockRejectedValue(
      new CimdFetchError('https://ai.example.com/client.json', new Error('HTTP 403')),
    )

    // #when
    const res = await openPage()

    // #then
    const page = await res.text()
    expect(res.status).toBe(400)
    expect(page).toContain('start again from your AI app')
    expect(page).not.toContain('HTTP 403')
  })
})

describe('the approval page’s script', () => {
  async function runScript() {
    const [script] = scriptsIn(await (await openPage()).text())
    const form = new EventTarget()
    const page = new EventTarget()
    runInNewContext(script, {
      document: { querySelector: () => form },
      addEventListener: page.addEventListener.bind(page),
    })
    return {
      submit: (timeStamp = 1000) =>
        form.dispatchEvent(
          Object.defineProperty(new Event('submit', { cancelable: true }), 'timeStamp', {
            value: timeStamp,
          }),
        ),
      show: (persisted: boolean) =>
        page.dispatchEvent(Object.assign(new Event('pageshow'), { persisted })),
    }
  }

  it('lets only the first of several quick submits through', async () => {
    // #given
    const { submit } = await runScript()

    // #when
    const sent = [submit(), submit(), submit()]

    // #then
    expect(sent).toEqual([true, false, false])
  })

  it('lets another submit through five seconds after the first', async () => {
    // #given
    const { submit } = await runScript()
    submit(1000)

    // #when
    const sent = [submit(3000), submit(5999), submit(6000), submit(6001)]

    // #then
    expect(sent).toEqual([false, false, true, false])
  })

  it('lets a submit through again when the browser brings the page back', async () => {
    // #given
    const { submit, show } = await runScript()
    submit()

    // #when
    show(true)

    // #then
    expect([submit(), submit()]).toEqual([true, false])
  })

  it('still counts a submit made before the page finished loading', async () => {
    // #given
    const { submit, show } = await runScript()
    submit()

    // #when
    show(false)

    // #then
    expect(submit()).toBe(false)
  })
})

describe('/authorize without the AI connection set up', () => {
  it.each(['GET', 'POST'])('answers %s like an unknown address', async (method) => {
    // #given
    const env = { OAUTH_PROVIDER: undefined }
    const unknown = await send('/nothing-here', { method }, env)

    // #when
    const res = await send('/authorize', { method }, env)

    // #then
    expect([res.status, await res.text()]).toEqual([404, await unknown.text()])
  })
})

describe('approving a connection', () => {
  it('goes back to the AI app', async () => {
    // #given
    addCode()
    await openPage()

    // #when
    const res = await connect()

    // #then
    expect({
      status: res.status,
      location: res.headers.get('Location'),
      cookie: res.headers.get('Set-Cookie'),
      referrer: res.headers.get('Referrer-Policy'),
    }).toEqual({
      status: 302,
      location: 'https://ai.example.com/callback?code=grant-code&state=state-1',
      cookie: '__Host-oauth-consent-1=; Max-Age=0',
      referrer: 'no-referrer',
    })
  })

  it.each([
    ['read', ['read']],
    ['edit', ['read', 'edit']],
    ['everything', ['read']],
  ])('for %s gives the scopes %j', async (access, scope) => {
    // #given
    addCode()
    await openPage()

    // #when
    await connect({ access })

    // #then
    expect(oauth.approveConsent).toHaveBeenCalledWith(expect.any(Request), 'handle-1', { scope })
    expect(oauth.completeAuthorization).toHaveBeenCalledWith(expect.objectContaining({ scope }))
  })

  it('stores the connection', async () => {
    // #given
    addCode()
    await openPage()

    // #when
    await connect({ access: 'edit' })

    // #then
    expect(await connections()).toEqual([
      expect.objectContaining({
        client_name: 'Example AI',
        redirect_host: 'ai.example.com',
        access: 'edit',
      }),
    ])
  })

  it('stores the name the person saw', async () => {
    // #given
    oauth = createFakeOAuth({ clientName: `Exam\u202Eple ${'x'.repeat(500)}` })
    addCode()
    const page = await (await openPage()).text()

    // #when
    await connect()

    // #then
    const [{ client_name }] = await connections()
    expect(page).toContain(`Connect ${client_name} to Pancakemaker?`)
  })

  it('finishes with only the person’s and the connection’s IDs', async () => {
    // #given
    addCode()
    await openPage()

    // #when
    await connect()

    // #then
    const [{ id }] = await connections()
    expect(oauth.completeAuthorization).toHaveBeenCalledWith({
      request: expect.objectContaining({ state: 'state-1' }),
      userId: USER_ID,
      metadata: { connectionId: id },
      scope: ['read'],
      props: { userId: USER_ID, connectionId: id },
    })
  })

  it('leaves no connection behind when it can’t be finished', async () => {
    // #given
    oauth.completeAuthorization.mockRejectedValue(
      new CimdFetchError('https://ai.example.com/client.json', new Error('HTTP 403')),
    )
    addCode()
    await openPage()

    // #when
    const res = await connect()

    // #then
    expect({ status: res.status, connections: await connections() }).toEqual({
      status: 400,
      connections: [],
    })
  })

  it('accepts the email in capitals and with spaces around both fields', async () => {
    // #given
    addCode()
    await openPage()

    // #when
    const res = await connect({ email: ' A@Example.com ', code: ` ${CODE} ` })

    // #then
    expect(res.status).toBe(302)
  })

  it('refuses a form that was already used', async () => {
    // #given
    addCode()
    addCode({ code: '654321' })
    await openPage()
    await connect()

    // #when
    const res = await connect({ code: '654321' })

    // #then
    expect([res.status, res.headers.get('Location')]).toEqual([400, null])
    expect(await connections()).toHaveLength(1)
  })

  it('lets one code approve only one of two forms sent at once', async () => {
    // #given
    addCode()
    await openPage()
    await openPage()

    // #when
    const responses = await Promise.all([
      connect({ handle: 'handle-1' }),
      connect({ handle: 'handle-2' }),
    ])

    // #then
    expect(responses.map((res) => res.status).sort()).toEqual([302, 401])
    expect(oauth.approveConsent).toHaveBeenCalledTimes(1)
  })
})

describe('a code used here and in the app at once', () => {
  it('is refused in the app when this page used it first', async () => {
    // #given
    addCode()
    await openPage()
    const DB = interruptTokenLookup(d1.db, () => connect())

    // #when
    const res = await verifyCode(CODE, EMAIL, { DB })

    // #then
    expect([res.status, await res.json()]).toEqual([401, { error: 'Token already used' }])
    expect(await connections()).toHaveLength(1)
  })

  it('is refused here when the app used it first', async () => {
    // #given
    addCode()
    await openPage()
    const DB = interruptTokenLookup(d1.db, () => verifyCode(CODE))

    // #when
    const res = await submit(
      { decision: 'connect', email: EMAIL, code: CODE, access: 'read' },
      { env: { DB } },
    )

    // #then
    expect([res.status, await connections()]).toEqual([401, []])
    expect(await res.text()).toContain(NO_MATCH)
  })
})

describe('a sign-in that fails', () => {
  async function expectRefused(res: Response, message: string): Promise<void> {
    const page = await res.text()
    expect(res.status).toBe(401)
    expect(page).toMatch(new RegExp(`role="alert"[^>]*>\\s*${message}`))
    expect(oauth.approveConsent).not.toHaveBeenCalled()
  }

  it('says so for a wrong code', async () => {
    // #given
    addCode()
    await openPage()

    // #when
    const res = await connect({ code: '000000' })

    // #then
    await expectRefused(res, NO_MATCH)
  })

  it('says the same for a used code', async () => {
    // #given
    addCode()
    await openPage()
    await openPage()
    await connect()
    oauth.approveConsent.mockClear()

    // #when
    const res = await connect({ handle: 'handle-2' })

    // #then
    await expectRefused(res, NO_MATCH)
  })

  it('says the same for an expired code', async () => {
    // #given
    addCode({ expiresAt: '2026-01-01T00:15:00.000Z' })
    await openPage()

    // #when
    const res = await connect()

    // #then
    await expectRefused(res, NO_MATCH)
  })

  it('says the same for an email without an account, and doesn’t create one', async () => {
    // #given
    addCode({ email: 'b@example.com' })
    await openPage()

    // #when
    const res = await connect({ email: 'b@example.com' })

    // #then
    await expectRefused(res, NO_MATCH)
    expect(await userCount()).toBe(1)
  })

  it('refuses the right code after too many wrong ones, with the same message', async () => {
    // #given
    addCode()
    await openPage()
    for (let i = 0; i < 5; i++) await connect({ code: '000000' })

    // #when
    const res = await connect()

    // #then
    await expectRefused(res, NO_MATCH)
  })

  it('gives no hint that an account has an unused code from Add a device', async () => {
    // #given
    const device = await createAuthToken(d1.db, EMAIL, TOKEN_EXPIRY_MINUTES, MAX_UNUSED)
    const tryCodes = async (email: string) => {
      const responses = []
      for (let i = 0; i < 6; i++) responses.push(await connect({ email, code: 'wrong' }))
      return [...responses, await connect({ email, code: device!.code })]
    }

    // #when
    const known = await Promise.all((await tryCodes(EMAIL)).map(answer))
    const unknown = await Promise.all((await tryCodes('b@example.com')).map(answer))

    // #then
    expect(unknown).toEqual(known)
    expect(known.map(({ status }) => status)).toEqual(Array(7).fill(401))
    expect(known[6].body).toContain(NO_MATCH)
  })

  it.each([
    ['email', { email: ' ' }],
    ['code', { code: '' }],
  ])('asks for a missing %s without counting a try', async (_field, fields) => {
    // #given
    addCode()
    await openPage()
    for (let i = 0; i < 6; i++) await connect(fields)

    // #when
    const missing = await connect(fields)
    const complete = await connect()

    // #then
    expect([missing.status, complete.status]).toEqual([400, 302])
    expect(await missing.text()).toContain('Enter your email and your sign-in code.')
  })

  it('keeps the email and the choice, but not the code', async () => {
    // #given
    await openPage()

    // #when
    const page = await (
      await connect({ email: '"><b>@example.com', code: '000000', access: 'edit' })
    ).text()

    // #then
    expect(page).toContain('value="&quot;&gt;&lt;b&gt;@example.com"')
    expect(checkedAccess(page)).toEqual(['edit'])
    expect(page).not.toContain('000000')
  })

  it('can be tried again with the new form', async () => {
    // #given
    addCode()
    await openPage()
    const page = await (await connect({ code: '000000' })).text()

    // #when
    const res = await connect({ handle: handleIn(page)! })

    // #then
    expect(handleIn(page)).toBe('handle-2')
    expect(res.headers.get('Location')).toContain('state=state-1')
  })

  it('checks the carried request again in full', async () => {
    // #given
    await openPage()

    // #when
    const res = await connect({ code: '000000', query: '?client_id=unknown' })

    // #then
    expect([res.status, oauth.beginConsent.mock.calls.length]).toEqual([400, 1])
  })

  it('can’t point the check at another address', async () => {
    // #given
    await openPage()

    // #when
    await connect({ code: '000000', query: '//evil.example.com/x?client_id=client-1' })

    // #then
    const { url, method } = oauth.parseAuthRequest.mock.calls[1][0]
    expect([method, new URL(url).origin, new URL(url).pathname]).toEqual([
      'GET',
      'http://localhost',
      '/authorize',
    ])
  })
})

describe('Cancel', () => {
  it('goes back to the AI app without an email or code', async () => {
    // #given
    await openPage()

    // #when
    const res = await submit({ decision: 'cancel' })

    // #then
    expect([res.status, res.headers.get('Location')]).toEqual([
      302,
      'https://ai.example.com/callback?error=access_denied&state=state-1',
    ])
    expect(oauth.approveConsent).not.toHaveBeenCalled()
  })
})

describe('a form without a known choice', () => {
  it('approves nothing', async () => {
    // #given
    addCode()
    await openPage()

    // #when
    const res = await connect({ decision: 'something' })

    // #then
    expect([res.status, oauth.approveConsent.mock.calls.length]).toEqual([400, 0])
  })
})

describe('Email me a code', () => {
  const askForCode = (email = EMAIL, env: Record<string, unknown> = EMAIL_ENV) =>
    submit({ decision: 'email', email, access: 'edit' }, { env })

  const mockResend = (response = () => Response.json({ id: 'email-1' })) =>
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => response())

  it.each([{}, { RESEND_API_KEY: 're_test' }, { EMAIL_FROM: 'ledger@example.org' }])(
    'is absent when only %j is set',
    async (env) => {
      // #when
      const page = await (await openPage(env)).text()

      // #then
      expect(page).not.toContain('Email me a code')
    },
  )

  const askMagicLink = (email: string) =>
    send(
      '/auth/magic-link',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email }),
      },
      EMAIL_ENV,
    )

  async function expectSameForBoth(
    steps: (email: string) => Promise<Response[]>,
  ): Promise<{ status: number; body: string }[]> {
    const known = await Promise.all((await steps(EMAIL)).map(answer))
    const unknown = await Promise.all((await steps('b@example.com')).map(answer))
    expect(unknown).toEqual(known)
    return known
  }

  it('answers a known and an unknown address the same through six wrong codes', async () => {
    // #given
    mockResend()

    // #when
    const answers = await expectSameForBoth(async (email) => {
      const responses = [await askForCode(email)]
      for (let i = 0; i < 6; i++) responses.push(await connect({ email, code: 'wrong' }))
      return responses
    })

    // #then
    expect(answers[0].status).toBe(200)
    expect(answers[0].body).toMatch(new RegExp(`role="status"[^>]*>\\s*${CODE_SENT}`))
    expect(answers[1].body).toContain(NO_MATCH)
    expect(answers[6].body).toContain(NO_MATCH)
  })

  it('answers both the same once it refuses more codes, here and in the app', async () => {
    // #given
    mockResend()

    // #when
    const answers = await expectSameForBoth(async (email) => {
      const responses = []
      for (let i = 0; i < 6; i++) responses.push(await askForCode(email))
      return [...responses, await askMagicLink(email)]
    })

    // #then
    expect(answers.map(({ status }) => status)).toEqual([200, 200, 200, 200, 200, 429, 429])
    expect(answers[5].body).toMatch(new RegExp(`role="alert"[^>]*>\\s*${TOO_MANY_CODES}`))
    expect(answers[6].body).toContain(TOO_MANY_CODES)
  })

  it('answers both the same after a failed send and a wrong code', async () => {
    // #given
    vi.spyOn(console, 'error').mockImplementation(() => {})
    mockResend(() => new Response('', { status: 500 }))

    // #when
    const answers = await expectSameForBoth(async (email) => [
      await askForCode(email),
      await connect({ email, code: 'wrong' }),
    ])

    // #then
    expect(answers.map(({ status }) => status)).toEqual([503, 401])
    expect(answers[0].body).toMatch(new RegExp(`role="alert"[^>]*>\\s*${SEND_FAILED}`))
    expect(answers[1].body).toContain(NO_MATCH)
  })

  it('sends a code that approves the connection', async () => {
    // #given
    const resend = mockResend()
    await openPage(EMAIL_ENV)
    const page = await (await askForCode()).text()
    const sent = JSON.parse(String(resend.mock.calls[0][1]?.body)) as { to: string; html: string }

    // #when
    const res = await connect({
      handle: handleIn(page)!,
      code: sent.html.match(/>(\d{6})</)![1],
    })

    // #then
    expect([sent.to, checkedAccess(page), res.status]).toEqual([EMAIL, ['edit'], 302])
  })

  it('refuses the right code for an address without an account, and creates none', async () => {
    // #given
    const resend = mockResend()
    await openPage(EMAIL_ENV)
    await askForCode('b@example.com')
    const { html } = JSON.parse(String(resend.mock.calls[0][1]?.body)) as { html: string }

    // #when
    const res = await connect({ email: 'b@example.com', code: html.match(/>(\d{6})</)![1] })

    // #then
    expect([res.status, await userCount()]).toEqual([401, 1])
    expect(await res.text()).toContain(NO_MATCH)
  })

  it('sends nothing when the original request isn’t valid', async () => {
    // #given
    const resend = mockResend()
    await openPage(EMAIL_ENV)

    // #when
    const res = await submit(
      { decision: 'email', email: EMAIL, query: '?client_id=unknown' },
      { env: EMAIL_ENV },
    )

    // #then
    expect([res.status, resend.mock.calls.length, d1.authTokenCount()]).toEqual([400, 0, 0])
    expect(await res.text()).toContain('start again from your AI app')
  })

  it('asks for an email address when there isn’t one', async () => {
    // #given
    await openPage(EMAIL_ENV)

    // #when
    const res = await askForCode('not-an-email')

    // #then
    expect([res.status, d1.authTokenCount()]).toEqual([400, 0])
    expect(await res.text()).toContain('Enter your Pancakemaker email first.')
  })

  it('doesn’t promise an email the server can’t send', async () => {
    // #given
    await openPage()

    // #when
    const res = await askForCode(EMAIL, {})

    // #then
    expect([res.status, d1.authTokenCount()]).toEqual([400, 0])
    expect(await res.text()).not.toContain(CODE_SENT)
  })

  it('logs a failed send without the address, the code or the answer', async () => {
    // #given
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    mockResend(() => new Response(`${EMAIL} is blocked`, { status: 422 }))
    await openPage(EMAIL_ENV)

    // #when
    await askForCode()

    // #then
    expect(log.mock.calls).toEqual([
      ['Sending a sign-in code from the approval page failed', 'Error'],
    ])
  })
})

describe('the approval page’s rate limit', () => {
  const ip = '192.0.2.10'

  it('shows a readable page when it is over', async () => {
    // #given
    const limit = vi.fn(async () => ({ success: false }))
    addCode()
    await openPage()

    // #when
    const res = await submit(
      { decision: 'connect', email: EMAIL, code: CODE },
      { ip, env: { SIGN_IN_LIMITER: { limit } } },
    )

    // #then
    expect([res.status, res.headers.get('Content-Type')]).toEqual([429, 'text/html; charset=UTF-8'])
    expect(await res.text()).toContain('Too many tries. Wait a minute, then try again.')
    expect(limit).toHaveBeenCalledWith({ key: `/authorize:${ip}` })
    expect(oauth.approveConsent).not.toHaveBeenCalled()
  })

  it('also covers opening the page, before anything is stored', async () => {
    // #given
    const limit = vi.fn(async () => ({ success: false }))

    // #when
    const res = await send(
      `/authorize${QUERY}`,
      { headers: { 'CF-Connecting-IP': ip } },
      { SIGN_IN_LIMITER: { limit } },
    )

    // #then
    expect(res.status).toBe(429)
    expect(await res.text()).toContain('Too many tries. Wait a minute, then try again.')
    expect(limit).toHaveBeenCalledWith({ key: `/authorize:${ip}` })
    expect(oauth.beginConsent).not.toHaveBeenCalled()
  })

  it('counts every spelling of the address together', async () => {
    // #given
    const limit = vi.fn(async () => ({ success: true }))

    // #when
    await send(
      `/%61uthorize${QUERY}`,
      { headers: { 'CF-Connecting-IP': ip } },
      { SIGN_IN_LIMITER: { limit } },
    )

    // #then
    expect(limit).toHaveBeenCalledWith({ key: `/authorize:${ip}` })
  })
})
