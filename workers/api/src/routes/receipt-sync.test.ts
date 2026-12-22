import { beforeEach, describe, expect, it } from 'vitest'
import { sign } from 'hono/jwt'
import app from '../index.js'
import { eraseDeletedReceipts } from '../lib/receipt-cleanup.js'
import { createTestD1, type TestD1 } from '../test-d1.js'
import { createTestR2, type TestR2 } from '../test-r2.js'
import type { Bindings } from '../types.js'

const JWT_SECRET = 'test-secret-key-for-testing'
const ID = '11111111-1111-4111-8111-111111111111'
const DAY_MS = 24 * 60 * 60 * 1000
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0])

let d1: TestD1
let r2: TestR2
let env: Bindings

beforeEach(async () => {
  d1 = createTestD1()
  r2 = createTestR2()
  env = { DB: d1.db, RECEIPTS: r2.bucket, JWT_SECRET } as Bindings
  await call(`/receipts/${ID}`, {
    method: 'PUT',
    body: JPEG as BodyInit,
    headers: { 'Content-Type': 'image/jpeg' },
  })
})

async function call(path: string, init: RequestInit, user = 'user-1'): Promise<Response> {
  const now = Math.floor(Date.now() / 1000)
  const jwt = await sign({ sub: user, iat: now, exp: now + 3600 }, JWT_SECRET)
  return app.request(
    path,
    { ...init, headers: { Authorization: `Bearer ${jwt}`, ...init.headers } },
    env,
  )
}

function pushReceipt(change: Record<string, unknown>, user?: string): Promise<Response> {
  return call(
    '/sync/push',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        entries: [
          {
            id: crypto.randomUUID(),
            table_name: 'receipts',
            record_id: ID,
            action: 'update',
            payload: JSON.stringify({ id: ID, ...change }),
            local_timestamp: '2026-01-05T00:00:00.000Z',
          },
        ],
      }),
    },
    user,
  )
}

const inDays = (days: number): Date => new Date(Date.now() + days * DAY_MS)

describe('deleting receipts', () => {
  it('counts only the pushed entries as synced', async () => {
    // #when
    const res = await pushReceipt({ deleted_at: '2026-01-05T00:00:00.000Z' })

    // #then
    expect(await res.json()).toMatchObject({ synced: 1 })
  })

  it('keeps a deleted file for 30 days', async () => {
    // #given
    await pushReceipt({ deleted_at: '2026-01-05T00:00:00.000Z' })

    // #when
    await eraseDeletedReceipts(env, inDays(29))

    // #then
    expect(r2.objects.size).toBe(1)
  })

  it('erases a deleted file after 30 days', async () => {
    // #given
    await pushReceipt({ deleted_at: '2026-01-05T00:00:00.000Z' })

    // #when
    const erased = await eraseDeletedReceipts(env, inDays(31))

    // #then
    expect(erased).toBe(1)
    expect(r2.objects.size).toBe(0)
  })

  it('keeps a file whose deletion was undone', async () => {
    // #given
    await pushReceipt({ deleted_at: '2026-01-05T00:00:00.000Z' })
    await pushReceipt({ deleted_at: null })

    // #when
    await eraseDeletedReceipts(env, inDays(31))

    // #then
    expect(r2.objects.size).toBe(1)
  })

  it('ignores a deletion pushed by someone who does not own the file', async () => {
    // #given
    await pushReceipt({ deleted_at: '2026-01-05T00:00:00.000Z' }, 'user-2')

    // #when
    await eraseDeletedReceipts(env, inDays(31))

    // #then
    expect(r2.objects.size).toBe(1)
  })

  it('leaves the file alone when other details change', async () => {
    // #given
    await pushReceipt({ deleted_at: '2026-01-05T00:00:00.000Z' })
    await pushReceipt({ vendor: 'Corner Cafe' })

    // #then
    expect(await eraseDeletedReceipts(env, inDays(31))).toBe(1)
  })

  it('does nothing without a bucket', async () => {
    expect(await eraseDeletedReceipts({ ...env, RECEIPTS: undefined }, inDays(31))).toBe(0)
  })
})

describe('receipt history', () => {
  it('returns only receipt entries when asked', async () => {
    // #given
    d1.insertSyncEntry({
      id: 'expense-entry',
      user_id: 'user-1',
      server_timestamp: '2026-01-01T00:00:00.000Z',
    })
    await pushReceipt({ vendor: 'Corner Cafe' })

    // #when
    const res = await call('/sync/pull?table=receipts', {})
    const { entries } = (await res.json()) as { entries: { table_name: string }[] }

    // #then
    expect(entries.map((e) => e.table_name)).toEqual(['receipts'])
  })
})
