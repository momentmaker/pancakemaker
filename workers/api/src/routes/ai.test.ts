import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GrantSummary } from '@cloudflare/workers-oauth-provider'
import app from '../index.js'
import { listConnections, startCall } from '../ai/connections.js'
import { makeReceiptLink } from '../ai/receipt-links.js'
import {
  addFile,
  addTestConnection,
  API_URL,
  createTestAi,
  JWT_SECRET,
  type TestAi,
} from '../ai/test-mcp.js'
import { createToken } from '../lib/jwt.js'

const ID = '11111111-1111-4111-8111-111111111111'
const PDF = new TextEncoder().encode('%PDF-1.7\n%test')

let ai: TestAi

beforeEach(() => {
  ai = createTestAi()
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

async function request(
  path: string,
  init: RequestInit = {},
  env: Record<string, unknown> = {},
  user = 'user-1',
): Promise<Response> {
  const token = await createToken(user, JWT_SECRET)
  return app.request(
    path,
    { ...init, headers: { Authorization: `Bearer ${token}` } },
    { ...ai.env, ...env },
  )
}

const grant = (id: string, connectionId: string): GrantSummary => ({
  id,
  clientId: 'https://ai.example.com/client.json',
  userId: 'user-1',
  scope: ['read'],
  metadata: { connectionId },
  createdAt: 0,
})

function fakeOAuth(pages: GrantSummary[][]) {
  return {
    listUserGrants: vi.fn(async (_userId: string, options?: { cursor?: string }) => {
      const page = Number(options?.cursor ?? 0)
      const cursor = page + 1 < pages.length ? String(page + 1) : undefined
      return { items: pages[page], cursor }
    }),
    revokeGrant: vi.fn(async () => {}),
  }
}

describe('a server without the AI connection', () => {
  it.each([
    ['AI_LEDGER', 'GET', '/ai/connections'],
    ['OAUTH_KV', 'DELETE', '/ai/connections/connection-1'],
    ['API_URL', 'GET', '/ai/files/token'],
  ])('without %s answers ai_off to %s %s', async (missing, method, path) => {
    // #when
    const res = await app.request(path, { method }, { ...ai.env, [missing]: undefined })

    // #then
    expect(res.status).toBe(404)
    expect(await res.json()).toMatchObject({ code: 'ai_off' })
  })
})

describe('GET /ai/connections', () => {
  it('needs a sign-in', async () => {
    expect((await app.request('/ai/connections', {}, ai.env)).status).toBe(401)
  })

  it('returns the address to add and only this person’s connections', async () => {
    // #given
    await addTestConnection(ai.db, 'user-1', 'connection-1')
    await addTestConnection(ai.db, 'user-2', 'connection-2')

    // #when
    const res = await request('/ai/connections')

    // #then
    expect(await res.json()).toEqual({
      address: `${API_URL}/mcp`,
      connections: [
        {
          id: 'connection-1',
          client_name: 'Example AI',
          redirect_host: 'ai.example.com',
          access: 'read',
          created_at: expect.any(String),
          last_used_at: null,
        },
      ],
    })
  })
})

describe('DELETE /ai/connections/:id', () => {
  const remove = (id: string, oauth: ReturnType<typeof fakeOAuth>) =>
    request(`/ai/connections/${id}`, { method: 'DELETE' }, { OAUTH_PROVIDER: oauth })

  it('needs a sign-in', async () => {
    const res = await app.request('/ai/connections/connection-1', { method: 'DELETE' }, ai.env)
    expect(res.status).toBe(401)
  })

  it('stops the connection and revokes only its own grant', async () => {
    // #given
    const client = 'https://ai.example.com/client.json'
    await addTestConnection(ai.db, 'user-1', 'connection-1', client)
    await addTestConnection(ai.db, 'user-1', 'connection-2', client)
    const oauth = fakeOAuth([
      [grant('grant-2', 'connection-2')],
      [grant('grant-1', 'connection-1')],
    ])

    // #when
    const res = await remove('connection-1', oauth)

    // #then
    expect(res.status).toBe(200)
    expect(oauth.revokeGrant.mock.calls).toEqual([['grant-1', 'user-1']])
    const left = await listConnections(ai.db, 'user-1', new Date())
    expect(left.map(({ id }) => id)).toEqual(['connection-2'])
  })

  it('does not find another person’s connection', async () => {
    // #given
    await addTestConnection(ai.db, 'user-2', 'connection-2')
    const oauth = fakeOAuth([[grant('grant-2', 'connection-2')]])

    // #when
    const res = await remove('connection-2', oauth)

    // #then
    expect(res.status).toBe(404)
    expect(oauth.revokeGrant).not.toHaveBeenCalled()
    expect(await startCall(ai.db, 'user-2', 'connection-2', new Date())).toMatchObject({
      status: 'ok',
    })
  })

  it('still disconnects when revoking fails, and logs only the error’s name', async () => {
    // #given
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    await addTestConnection(ai.db, 'user-1', 'connection-1')
    const oauth = fakeOAuth([[grant('grant-1', 'connection-1')]])
    oauth.revokeGrant.mockRejectedValue(new RangeError('grant:user-1:grant-1'))

    // #when
    const res = await remove('connection-1', oauth)

    // #then
    expect(res.status).toBe(200)
    expect(await startCall(ai.db, 'user-1', 'connection-1', new Date())).toEqual({
      status: 'disconnected',
    })
    expect(log.mock.calls).toEqual([
      ['Revoking a disconnected AI’s access failed', { error: 'RangeError' }],
    ])
  })
})

describe('GET /ai/files/:token', () => {
  const linkTo = async (userId = 'user-1'): Promise<string> =>
    (await makeReceiptLink(ai.env, { userId, receiptId: ID })).slice(API_URL.length)
  const open = (path: string, env = {}) => app.request(path, {}, { ...ai.env, ...env })
  const plain404 = async (res: Response) => [res.status, await res.text()]
  const NOT_FOUND = [404, '404 Not Found']

  it('returns the file without a sign-in', async () => {
    // #given
    await addFile(ai, 'user-1', ID, 'application/pdf', PDF)

    // #when
    const res = await open(await linkTo())

    // #then
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(PDF)
    expect(Object.fromEntries(res.headers)).toMatchObject({
      'content-type': 'application/pdf',
      'content-length': String(PDF.byteLength),
      'x-content-type-options': 'nosniff',
      'cache-control': 'private, no-store',
      'referrer-policy': 'no-referrer',
      'content-security-policy': "default-src 'none'; sandbox",
    })
  })

  it('stops after 15 minutes', async () => {
    // #given
    await addFile(ai, 'user-1', ID, 'application/pdf', PDF)
    const path = await linkTo()

    // #when
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 15 * 60 * 1000 })

    // #then
    expect(await plain404(await open(path))).toEqual(NOT_FOUND)
  })

  it('refuses a sign-in token', async () => {
    const path = `/ai/files/${await createToken('user-1', JWT_SECRET)}`
    expect(await plain404(await open(path))).toEqual(NOT_FOUND)
  })

  it('does not open another person’s file', async () => {
    // #given
    await addFile(ai, 'user-2', ID, 'application/pdf', PDF)

    // #then
    expect(await plain404(await open(await linkTo('user-1')))).toEqual(NOT_FOUND)
  })

  it('stops when the receipt is removed', async () => {
    // #given
    await addFile(ai, 'user-1', ID, 'application/pdf', PDF)
    const path = await linkTo()

    // #when
    await ai.db
      .prepare('UPDATE receipt_files SET deleted_at = ?')
      .bind('2026-10-06T00:00:00.000Z')
      .run()

    // #then
    expect(await plain404(await open(path))).toEqual(NOT_FOUND)
  })

  it('is not found when the file is missing or receipts are off', async () => {
    // #given
    await addFile(ai, 'user-1', ID, 'application/pdf', PDF)
    const path = await linkTo()

    // #then
    expect(await plain404(await open(path, { RECEIPTS: undefined }))).toEqual(NOT_FOUND)
    ai.r2.objects.clear()
    expect(await plain404(await open(path))).toEqual(NOT_FOUND)
  })
})
