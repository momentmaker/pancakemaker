import { createHash, randomBytes } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  addPerson,
  addTestBatch,
  addTestConnection,
  API_URL,
  COFFEE,
  createTestAi,
  type TestAi,
} from './ai/test-mcp.js'
import { startEmail } from './inbox/inbox-record.js'
import { createAuthToken } from './lib/auth-code.js'
import type { Bindings } from './types.js'
import worker from './worker.js'

const IP = '192.0.2.10'
const REGISTRATION = JSON.stringify({
  client_name: 'Example AI',
  redirect_uris: ['https://ai.example.com/callback'],
  token_endpoint_auth_method: 'none',
})

let ai: TestAi
let kv: Map<string, string>

function createTestKv(entries: Map<string, string>): KVNamespace {
  return {
    get: async (key: string, options?: { type?: string }) => {
      const value = entries.get(key)
      if (value === undefined) return null
      return options?.type === 'json' ? JSON.parse(value) : value
    },
    put: async (key: string, value: string) => {
      entries.set(key, value)
    },
    delete: async (key: string) => {
      entries.delete(key)
    },
    list: async ({ prefix = '', limit = 1000, cursor = '' }) => {
      const names = [...entries.keys()].filter((name) => name.startsWith(prefix) && name > cursor)
      names.sort()
      const keys = names.slice(0, limit).map((name) => ({ name }))
      return names.length > limit
        ? { keys, list_complete: false, cursor: keys[keys.length - 1].name }
        : { keys, list_complete: true }
    },
  } as unknown as KVNamespace
}

beforeEach(() => {
  ai = createTestAi()
  kv = new Map()
  ai.env.OAUTH_KV = createTestKv(kv)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  vi.restoreAllMocks()
})

const context = (): ExecutionContext =>
  ({ waitUntil: () => {}, passThroughOnException: () => {}, props: {} }) as ExecutionContext

const send = (path: string, init: RequestInit = {}, env: Partial<Bindings> = {}) =>
  worker.fetch(new Request(`${API_URL}${path}`, init), { ...ai.env, ...env }, context())

const register = (env: Partial<Bindings> = {}, headers: Record<string, string> = {}) =>
  send(
    '/oauth/register',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': IP, ...headers },
      body: REGISTRATION,
    },
    env,
  )

const failing = (message: string) =>
  new Proxy({}, { get: () => () => Promise.reject(new Error(message)) })

describe('the Worker without the AI connection', () => {
  describe.each(['AI_LEDGER', 'OAUTH_KV', 'API_URL'])('when %s is missing', (missing) => {
    const off = { [missing]: undefined }

    it('serves the existing routes', async () => {
      const res = await send('/health', {}, off)
      expect([res.status, await res.json()]).toEqual([
        200,
        { status: 'ok', receipts: true, ai: false },
      ])
    })

    it.each([
      '/mcp',
      '/authorize?client_id=x',
      '/oauth/register',
      '/oauth/token',
      '/ai/connections',
      '/.well-known/oauth-authorization-server',
    ])('does not find %s', async (path) => {
      expect((await send(path, {}, off)).status).toBe(404)
    })
  })
})

describe('the Worker with the AI connection', () => {
  it('sends an AI without a token to the sign-in', async () => {
    // #when
    const res = await send('/mcp', { method: 'POST', body: '{}' })

    // #then
    expect(res.status).toBe(401)
    expect(res.headers.get('WWW-Authenticate')).toContain(
      `${API_URL}/.well-known/oauth-protected-resource/mcp`,
    )
  })

  it('ignores cookies on /mcp', async () => {
    const res = await send('/mcp', { method: 'POST', body: '{}', headers: { Cookie: 'token=x' } })
    expect(res.status).toBe(401)
  })

  it('describes how to connect', async () => {
    // #when
    const res = await send('/.well-known/oauth-authorization-server')

    // #then
    expect(await res.json()).toMatchObject({
      issuer: API_URL,
      authorization_endpoint: `${API_URL}/authorize`,
      token_endpoint: `${API_URL}/oauth/token`,
      registration_endpoint: `${API_URL}/oauth/register`,
      scopes_supported: ['read', 'edit'],
      client_id_metadata_document_supported: true,
    })
  })

  it('asks for read access only', async () => {
    const res = await send('/.well-known/oauth-protected-resource/mcp')
    expect(await res.json()).toMatchObject({
      resource: `${API_URL}/mcp`,
      authorization_servers: [API_URL],
      scopes_supported: ['read'],
    })
  })

  it('does not let other websites read the existing routes', async () => {
    const res = await send('/health', { headers: { Origin: 'https://other.example' } })
    expect(res.headers.get('Access-Control-Allow-Origin')).toBe('https://app.example.com')
  })

  it('registers an app', async () => {
    // #given
    const limit = vi.fn(async () => ({ success: true }))

    // #when
    const res = await register({ SIGN_IN_LIMITER: { limit } })

    // #then
    expect(res.status).toBe(201)
    expect(limit.mock.calls).toEqual([[{ key: `/oauth/register:${IP}` }]])
  })

  it('refuses too many registrations and stores nothing', async () => {
    // #when
    const res = await register({ SIGN_IN_LIMITER: { limit: async () => ({ success: false }) } })

    // #then
    expect([res.status, await res.json()]).toEqual([
      429,
      {
        error: 'temporarily_unavailable',
        error_description: 'Too many tries. Wait a minute, then try again.',
      },
    ])
    expect(kv.size).toBe(0)
  })

  it('lets a website read that it registered too often and when to try again', async () => {
    // #given
    const origin = { Origin: 'https://ai.example.com' }
    const shared = (res: Response) =>
      [...res.headers].filter(([name]) => name === 'vary' || name.startsWith('access-control-'))
    const accepted = await register({}, origin)

    // #when
    const refused = await register(
      { SIGN_IN_LIMITER: { limit: async () => ({ success: false }) } },
      origin,
    )

    // #then
    expect([refused.status, refused.headers.get('Retry-After')]).toEqual([429, '60'])
    expect(shared(accepted)).not.toEqual([])
    expect(shared(refused)).toEqual(shared(accepted))
  })
})

describe('tokens of a connection', () => {
  const EMAIL = 'user-1@example.com'
  const CALLBACK = 'https://ai.example.com/callback'
  let clientId: string

  const exchange = (fields: Record<string, string>, env: Partial<Bindings> = {}) =>
    send(
      '/oauth/token',
      { method: 'POST', body: new URLSearchParams({ client_id: clientId, ...fields }) },
      env,
    )

  const refresh = (token: string, env: Partial<Bindings> = {}) =>
    exchange({ grant_type: 'refresh_token', refresh_token: token }, env)

  async function approve(): Promise<Record<string, string>> {
    const verifier = randomBytes(32).toString('base64url')
    const query = new URLSearchParams({
      response_type: 'code',
      client_id: clientId,
      redirect_uri: CALLBACK,
      scope: 'read',
      state: 'state-1',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
    })
    const page = await send(`/authorize?${query}`)
    const html = await page.text()
    const field = (name: string) =>
      (html.match(new RegExp(`name="${name}" value="([^"]*)"`))?.[1] ?? '').replaceAll('&amp;', '&')
    const signIn = await createAuthToken(ai.db, EMAIL, 15, 10)
    const approved = await send('/authorize', {
      method: 'POST',
      headers: { Cookie: page.headers.get('Set-Cookie')?.split(';')[0] ?? '' },
      body: new URLSearchParams({
        handle: field('handle'),
        query: field('query'),
        decision: 'connect',
        access: 'read',
        email: EMAIL,
        code: signIn?.code ?? '',
      }),
    })
    const code = new URL(approved.headers.get('Location') ?? '').searchParams.get('code') ?? ''
    return {
      grant_type: 'authorization_code',
      code,
      code_verifier: verifier,
      redirect_uri: CALLBACK,
    }
  }

  async function connect(): Promise<string> {
    const res = await exchange(await approve())
    return ((await res.json()) as { refresh_token: string }).refresh_token
  }

  const brokenDb = {
    prepare: () => ({ bind: () => failing('D1 is unavailable') }),
  } as unknown as D1Database

  const endInD1 = () =>
    ai.db
      .prepare('UPDATE ai_connections SET disconnected_at = ?')
      .bind('2026-01-01T00:00:00.000Z')
      .run()

  const grants = () => [...kv.keys()].filter((key) => key.startsWith('grant:'))

  beforeEach(async () => {
    await addPerson(ai.db, 'user-1')
    clientId = ((await (await register()).json()) as { client_id: string }).client_id
  })

  it('are renewed while it is live, without counting as a call', async () => {
    // #given
    const token = await connect()

    // #when
    const res = await refresh(token)

    // #then
    expect(res.status).toBe(200)
    const calls = await ai.db.prepare('SELECT * FROM ai_usage').bind().all()
    const used = await ai.db.prepare('SELECT last_used_at FROM ai_connections').bind().all()
    expect([calls.results, used.results]).toEqual([[], [{ last_used_at: null }]])
  })

  it('are refused for good once it ended', async () => {
    // #given
    const token = await connect()
    await endInD1()

    // #when
    const res = await refresh(token)

    // #then
    expect([res.status, await res.json()]).toMatchObject([400, { error: 'invalid_grant' }])
    expect(grants()).toEqual([])
  })

  it('are not given out when it ended before the app collected them', async () => {
    // #given
    const code = await approve()
    await endInD1()

    // #when
    const res = await exchange(code)

    // #then
    expect([res.status, await res.json()]).toMatchObject([400, { error: 'invalid_grant' }])
  })

  it('can be renewed again after the database failed', async () => {
    // #given
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    const token = await connect()

    // #when
    const failed = await refresh(token, { DB: brokenDb })

    // #then
    expect([failed.status, await failed.json()]).toMatchObject([
      503,
      { error: 'temporarily_unavailable' },
    ])
    expect(failed.headers.get('Retry-After')).toBe('60')
    expect(log.mock.calls).toEqual([['Checking an AI connection failed', { error: 'Error' }]])
    expect((await refresh(token)).status).toBe(200)
  })

  it('can still be collected after the database failed', async () => {
    // #given
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const code = await approve()

    // #when
    await exchange(code, { DB: brokenDb })

    // #then
    expect((await exchange(code)).status).toBe(200)
  })
})

describe('the daily schedule', () => {
  const run = (env: Partial<Bindings> = {}) =>
    worker.scheduled({} as ScheduledController, { ...ai.env, ...env })

  beforeEach(async () => {
    kv.set(
      'grant:user-1:old',
      JSON.stringify({ id: 'old', userId: 'user-1', clientId: 'client-1', expiresAt: 1 }),
    )
    await ai.db
      .prepare(
        `INSERT INTO receipt_files (id, user_id, content_type, byte_size, created_at, deleted_at)
         VALUES ('receipt-1', 'user-1', 'image/jpeg', 8, ?, ?)`,
      )
      .bind('2026-01-01T00:00:00.000Z', '2026-01-02T00:00:00.000Z')
      .run()
    const props = await addTestConnection(ai.db, 'user-1', 'connection-1', { access: 'edit' })
    const change = { table: 'expenses', id: 'expense-1', before: null, after: COFFEE } as const
    const daysAgo = (days: number) => new Date(Date.now() - days * 24 * 60 * 60 * 1000)
    await addTestBatch(ai.db, props, 'old', [change], daysAgo(91))
    await addTestBatch(ai.db, props, 'recent', [change], daysAgo(89))
  })

  const batchesLeft = async () =>
    (
      await ai.db.prepare('SELECT id FROM ai_batches ORDER BY id').bind().all<{ id: string }>()
    ).results.map((batch) => batch.id)

  const filesLeft = async () =>
    (await ai.db.prepare('SELECT id FROM receipt_files').bind().all()).results.length

  it('erases old receipts, expired AI access and old batches', async () => {
    await run()
    expect([await filesLeft(), kv.size, await batchesLeft()]).toEqual([0, 0, ['recent']])
  })

  const expectedLeft = async () =>
    (
      await ai.db.prepare('SELECT id FROM ai_expected_receipts').bind().all<{ id: string }>()
    ).results.map((row) => row.id)

  it.each<[string, Partial<Bindings>]>([
    ['on', {}],
    ['off', { AI_LEDGER: undefined }],
  ])('stops waiting for old receipts, with the AI connection %s', async (_state, env) => {
    // #given
    const add = (id: string, days: number) =>
      ai.db
        .prepare(
          `INSERT INTO ai_expected_receipts (
             id, user_id, batch_id, expense_key, file_name, created_at
           ) VALUES (?, 'user-1', 'recent', 'expense-1', 'a.jpg', ?)`,
        )
        .bind(id, new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString())
        .run()
    await add('old', 31)
    await add('young', 29)

    // #when
    await run(env)

    // #then
    expect(await expectedLeft()).toEqual(['young'])
  })

  describe('with an old email in the record of the receipt inbox', () => {
    const emailsLeft = async () =>
      (await ai.db.prepare('SELECT id FROM inbox_emails').bind().all()).results.length

    beforeEach(async () => {
      await startEmail(ai.db, { id: 'old', userId: 'user-1' }, new Date('2026-01-01T00:00:00Z'))
    })

    it('erases it', async () => {
      await run()
      expect(await emailsLeft()).toBe(0)
    })

    it('erases it when the other clean-ups fail', async () => {
      const result = run({
        OAUTH_KV: failing('KV is unavailable') as KVNamespace,
        RECEIPTS: failing('R2 is unavailable') as R2Bucket,
      })

      await expect(result).rejects.toThrow()
      expect(await emailsLeft()).toBe(0)
    })

    it('does the other clean-ups when erasing it fails', async () => {
      const prepare = (sql: string) => {
        if (sql.includes('inbox_emails')) throw new Error('D1 is unavailable')
        return ai.db.prepare(sql)
      }

      await expect(run({ DB: { ...ai.db, prepare } as D1Database })).rejects.toThrow(
        'D1 is unavailable',
      )
      expect([await filesLeft(), await batchesLeft()]).toEqual([0, ['recent']])
    })
  })

  it('erases old batches when both other clean-ups fail', async () => {
    // #when
    const result = run({
      OAUTH_KV: failing('KV is unavailable') as KVNamespace,
      RECEIPTS: failing('R2 is unavailable') as R2Bucket,
    })

    // #then
    await expect(result).rejects.toThrow()
    expect(await batchesLeft()).toEqual(['recent'])
  })

  it('does the other clean-ups when erasing old batches fails', async () => {
    // #given
    const prepare = (sql: string) => {
      if (sql.includes('ai_batches')) throw new Error('D1 is unavailable')
      return ai.db.prepare(sql)
    }

    // #when
    const result = run({ DB: { ...ai.db, prepare } as D1Database })

    // #then
    await expect(result).rejects.toThrow('D1 is unavailable')
    expect([await filesLeft(), kv.size]).toEqual([0, 0])
  })

  it('erases old batches after the AI connection was turned off', async () => {
    await run({ OAUTH_KV: undefined })
    expect(await batchesLeft()).toEqual(['recent'])
  })

  it('goes on where the last clean-up stopped', async () => {
    // #given
    const live = { userId: 'user-1', clientId: 'client-1' }
    kv.clear()
    kv.set('client:client-1', '{}')
    for (let i = 100; i < 250; i++)
      kv.set(`grant:user-1:${i}`, JSON.stringify({ id: `${i}`, ...live }))
    kv.set('grant:user-1:999', JSON.stringify({ id: '999', ...live, expiresAt: 1 }))

    // #when
    await run()
    expect(kv.has('grant:user-1:999')).toBe(true)
    await run()

    // #then
    expect(kv.has('grant:user-1:999')).toBe(false)
    expect(kv.has('grant:user-1:100')).toBe(true)
  })

  it('erases old receipts when cleaning up AI access fails', async () => {
    // #when
    const result = run({ OAUTH_KV: failing('KV is unavailable') as KVNamespace })

    // #then
    await expect(result).rejects.toThrow('KV is unavailable')
    expect(await filesLeft()).toBe(0)
  })

  it('cleans up AI access when erasing old receipts fails', async () => {
    // #when
    const result = run({ RECEIPTS: failing('R2 is unavailable') as R2Bucket })

    // #then
    await expect(result).rejects.toThrow('R2 is unavailable')
    expect(kv.has('grant:user-1:old')).toBe(false)
  })

  it('reports both errors when both clean-ups fail', async () => {
    // #when
    const result = run({
      OAUTH_KV: failing('KV is unavailable') as KVNamespace,
      RECEIPTS: failing('R2 is unavailable') as R2Bucket,
    })

    // #then
    await expect(result).rejects.toMatchObject({
      message: 'Error: R2 is unavailable; Error: KV is unavailable',
      errors: [new Error('R2 is unavailable'), new Error('KV is unavailable')],
    })
  })

  it('leaves AI access alone when the AI connection is off', async () => {
    // #when
    await run({ API_URL: undefined })

    // #then
    expect([await filesLeft(), kv.size]).toEqual([0, 1])
  })
})
