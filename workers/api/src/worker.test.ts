import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { API_URL, createTestAi, type TestAi } from './ai/test-mcp.js'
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

const register = (env: Partial<Bindings> = {}) =>
  send(
    '/oauth/register',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': IP },
      body: REGISTRATION,
    },
    env,
  )

describe('the Worker without the AI connection', () => {
  describe.each(['AI_LEDGER', 'OAUTH_KV', 'API_URL'])('when %s is missing', (missing) => {
    const off = { [missing]: undefined }

    it('serves the existing routes', async () => {
      const res = await send('/health', {}, off)
      expect([res.status, await res.json()]).toEqual([200, { status: 'ok', receipts: true }])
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
})

describe('the daily schedule', () => {
  const run = (env: Partial<Bindings> = {}) =>
    worker.scheduled({} as ScheduledController, { ...ai.env, ...env })

  const failing = (message: string) =>
    new Proxy({}, { get: () => () => Promise.reject(new Error(message)) })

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
  })

  const filesLeft = async () =>
    (await ai.db.prepare('SELECT id FROM receipt_files').bind().all()).results.length

  it('erases old receipts and expired AI access', async () => {
    await run()
    expect([await filesLeft(), kv.size]).toEqual([0, 0])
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

  it('leaves AI access alone when the AI connection is off', async () => {
    // #when
    await run({ API_URL: undefined })

    // #then
    expect([await filesLeft(), kv.size]).toEqual([0, 1])
  })
})
