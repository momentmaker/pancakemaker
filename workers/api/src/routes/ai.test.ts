import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GrantSummary } from '@cloudflare/workers-oauth-provider'
import app from '../index.js'
import { disconnect, listConnections, startCall } from '../ai/connections.js'
import { makeReceiptLink } from '../ai/receipt-links.js'
import { firstDevice, syncDevice, testPerson, type TestDevice } from '../ai/test-device.js'
import {
  addFile,
  addPerson,
  addTestBatch,
  addTestConnection,
  API_URL,
  COFFEE,
  createTestAi,
  JWT_SECRET,
  useRealCopies,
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
    ['AI_LEDGER', 'GET', '/ai/activity'],
    ['OAUTH_KV', 'GET', '/ai/activity/batch-1'],
    ['API_URL', 'POST', '/ai/activity/batch-1/undo'],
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
    await addTestConnection(ai.db, 'user-1', 'connection-1', { clientId: client })
    await addTestConnection(ai.db, 'user-1', 'connection-2', { clientId: client })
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

describe('the activity', () => {
  const at = (day: number): Date => new Date(Date.UTC(2026, 9, day))
  const change = {
    table: 'expenses',
    id: 'expense-1',
    before: COFFEE,
    after: { ...COFFEE, amount: 500 },
  } as const
  const batchView = (id: string, day: number) => ({
    id,
    app: 'Example AI',
    summary: 'Tidy October',
    created_at: at(day).toISOString(),
    undone_at: null,
    changes: 1,
    not_undone: 1,
    waiting_receipts: 0,
    can_undo: true,
  })
  const undo = (id: string, user = 'user-1') =>
    request(`/ai/activity/${id}/undo`, { method: 'POST' }, {}, user)
  const NOT_FOUND = [404, { error: 'No batch has this ID' }]
  const statusAndBody = async (res: Response) => [res.status, await res.json()]

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: at(8) })
    for (const user of ['user-1', 'user-2']) await addPerson(ai.db, user)
    const props = await addTestConnection(ai.db, 'user-1', 'connection-1', { access: 'edit' })
    await addTestBatch(ai.db, props, 'batch-1', [change], at(6))
    await addTestBatch(ai.db, props, 'batch-2', [change], at(7))
  })

  it.each([
    ['GET', '/ai/activity'],
    ['GET', '/ai/activity/batch-1'],
    ['POST', '/ai/activity/batch-1/undo'],
  ])('needs a sign-in for %s %s', async (method, path) => {
    expect((await app.request(path, { method }, ai.env)).status).toBe(401)
    expect(ai.copyOf('user-1').undo).not.toHaveBeenCalled()
  })

  it('lists the batches, newest first', async () => {
    expect(await statusAndBody(await request('/ai/activity'))).toEqual([
      200,
      { batches: [batchView('batch-2', 7), batchView('batch-1', 6)], next_cursor: null },
    ])
  })

  it('lists 50 batches at a time', async () => {
    // #given
    const props = { userId: 'user-1', connectionId: 'connection-1' }
    for (let i = 0; i < 49; i += 1) await addTestBatch(ai.db, props, `early-${i}`, [change], at(1))

    // #when
    const first = (await (await request('/ai/activity')).json()) as Record<string, unknown>
    const cursor = encodeURIComponent(first.next_cursor as string)
    const second = (await (await request(`/ai/activity?cursor=${cursor}`)).json()) as typeof first

    // #then
    expect([first.batches, second.batches]).toEqual([
      expect.objectContaining({ length: 50 }),
      [expect.objectContaining({ id: 'early-0' })],
    ])
    expect(second.next_cursor).toBeNull()
  })

  it('shows every field of a change, before and after', async () => {
    expect(await statusAndBody(await request('/ai/activity/batch-1'))).toEqual([
      200,
      {
        batch: batchView('batch-1', 6),
        changes: [
          {
            type: 'expense',
            kind: 'changed',
            id: 'expense-1',
            version: null,
            before: { ...COFFEE, amount: '4.50' },
            after: { ...COFFEE, amount: '5.00' },
            undone: false,
          },
        ],
        next_cursor: null,
      },
    ])
  })

  it('shows an added category and a deleted expense in full, newest first', async () => {
    // #given
    const category = { name: 'Books', color: '#aabbcc', route: 'personal' } as const
    await addTestBatch(
      ai.db,
      { userId: 'user-1', connectionId: 'connection-1' },
      'batch-3',
      [
        { table: 'categories', id: 'category-3', before: null, after: category },
        { table: 'expenses', id: 'expense-1', before: COFFEE, after: null },
      ],
      at(7),
    )

    // #when
    const { changes } = (await (await request('/ai/activity/batch-3')).json()) as {
      changes: unknown[]
    }

    // #then
    const view = { version: null, undone: false }
    expect(changes).toEqual([
      {
        ...view,
        type: 'expense',
        kind: 'deleted',
        id: 'expense-1',
        before: { ...COFFEE, amount: '4.50' },
        after: null,
      },
      { ...view, type: 'category', kind: 'added', id: 'category-3', before: null, after: category },
    ])
  })

  it.each(['/ai/activity', '/ai/activity/batch-1'])(
    'refuses a cursor %s did not give',
    async (path) => {
      expect(await statusAndBody(await request(`${path}?cursor=Corner`))).toEqual([
        400,
        { error: 'cursor must be a next_cursor from an earlier page' },
      ])
    },
  )

  it('keeps another person’s batches apart', async () => {
    // #given
    useRealCopies(ai.env)
    const as2 = (path: string) => request(path, {}, {}, 'user-2')

    // #then
    expect(await (await as2('/ai/activity')).json()).toEqual({ batches: [], next_cursor: null })
    expect(await statusAndBody(await as2('/ai/activity/batch-1'))).toEqual(NOT_FOUND)
    expect(await statusAndBody(await undo('batch-1', 'user-2'))).toEqual(NOT_FOUND)
  })

  it('does not find an unknown batch', async () => {
    expect(await statusAndBody(await request('/ai/activity/unknown'))).toEqual(NOT_FOUND)
  })

  it('undoes a batch for the person of the session', async () => {
    // #given
    const result = { undone: 1, kept: [], receipts_erased: 0, later_charges: 0 }
    ai.copyOf('user-1').undo.mockResolvedValue(result)

    // #when
    const res = await undo('batch-1')

    // #then
    expect(await statusAndBody(res)).toEqual([200, result])
    expect(ai.copyOf('user-1').undo.mock.calls).toEqual([
      [expect.objectContaining({ id: 'user-1' }), 'batch-1'],
    ])
  })

  it.each([
    ['UnknownBatchError', 'No batch has this ID', NOT_FOUND],
    [
      'InvalidEditError',
      'Everything in this batch was already undone',
      [409, { error: 'Everything in this batch was already undone', code: 'cannot_undo' }],
    ],
  ])('answers a %s of the copy', async (name, message, answer) => {
    // #given
    ai.copyOf('user-1').undo.mockRejectedValue(Object.assign(new Error(message), { name }))

    // #then
    expect(await statusAndBody(await undo('batch-1'))).toEqual(answer)
  })

  it('gives nothing away about an unexpected error', async () => {
    // #given
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    ai.copyOf('user-1').undo.mockRejectedValue(new RangeError('Corner Cafe 4.50 a@example.com'))

    // #when
    const res = await undo('batch-1')

    // #then
    expect(await statusAndBody(res)).toEqual([500, { error: 'Something went wrong' }])
    expect(log.mock.calls).toEqual([
      ['An AI route failed', { route: '/ai/activity/:id/undo', error: 'RangeError' }],
    ])
  })

  it('does not find a batch of an account that is gone', async () => {
    // #given
    await ai.db.prepare('DELETE FROM users WHERE id = ?').bind('user-1').run()

    // #then
    expect(await statusAndBody(await undo('batch-1'))).toEqual(NOT_FOUND)
    expect(ai.copyOf('user-1').undo).not.toHaveBeenCalled()
  })
})

describe('undoing when no app is connected any more', () => {
  const PERSON = testPerson('a')
  let device: TestDevice

  const descriptions = async (): Promise<unknown[]> => {
    await syncDevice(ai.db, device)
    return device.db.query('SELECT description FROM expenses WHERE deleted_at IS NULL')
  }

  it('takes back what the AI added on every device', async () => {
    // #given
    useRealCopies(ai.env)
    await ai.db
      .prepare(
        'INSERT INTO users (id, email, base_currency, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
      )
      .bind(PERSON.id, PERSON.email, 'USD', PERSON.created_at, PERSON.created_at)
      .run()
    device = await firstDevice(ai.db, PERSON)
    await addTestConnection(ai.db, PERSON.id, 'connection-9', { access: 'edit' })
    const [{ id }] = await device.db.query<{ id: string }>(
      `SELECT c.id FROM categories c JOIN routes r ON r.id = c.route_id
       WHERE r.type = 'personal' LIMIT 1`,
    )
    const copy = ai.env.AI_LEDGER.get(ai.env.AI_LEDGER.idFromName(PERSON.id))
    const { batch } = await copy.addExpenses(
      PERSON,
      'connection-9',
      [
        {
          date: '2026-10-05',
          amount: '4.50',
          currency: 'USD',
          category_id: id,
          description: 'Coffee at Corner Cafe',
        },
      ],
      { summary: 'Add October' },
    )
    expect(await descriptions()).toEqual([{ description: 'Coffee at Corner Cafe' }])
    await disconnect(ai.db, PERSON.id, 'connection-9', new Date())

    // #when
    const res = await request(`/ai/activity/${batch}/undo`, { method: 'POST' }, {}, PERSON.id)

    // #then
    expect([res.status, await res.json()]).toEqual([
      200,
      { undone: 1, kept: [], receipts_erased: 0, later_charges: 0 },
    ])
    expect(await descriptions()).toEqual([])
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
