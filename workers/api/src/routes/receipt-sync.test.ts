import { beforeEach, describe, expect, it } from 'vitest'
import { sign } from 'hono/jwt'
import type { ReceiptsConfig } from '@pancakemaker/shared'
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

function pushReceipt(
  change: Record<string, unknown>,
  user?: string,
  id: string = ID,
  entryId: string = crypto.randomUUID(),
): Promise<Response> {
  return call(
    '/sync/push',
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        entries: [
          {
            id: entryId,
            table_name: 'receipts',
            record_id: id,
            action: 'update',
            payload: JSON.stringify({ id, ...change }),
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

  it('keeps a restored file when the earlier deletion is sent again', async () => {
    // #given
    const deletion = { deleted_at: '2026-01-05T00:00:00.000Z' }
    await pushReceipt(deletion, undefined, ID, 'deletion-entry')
    await pushReceipt({ deleted_at: null })

    // #when
    await pushReceipt(deletion, undefined, ID, 'deletion-entry')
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

describe('the storage limit and removed files', () => {
  const fileId = (n: number): string => `${n}0000000-0000-4000-8000-000000000000`

  function setLimit(files: number): void {
    env.RECEIPT_STORAGE_MB = String((files * JPEG.byteLength) / 1024 / 1024)
  }

  function upload(id: string): Promise<Response> {
    return call(`/receipts/${id}`, {
      method: 'PUT',
      body: JPEG as BodyInit,
      headers: { 'Content-Type': 'image/jpeg' },
    })
  }

  const remove = (id: string): Promise<Response> =>
    pushReceipt({ deleted_at: '2026-01-05T00:00:00.000Z' }, undefined, id)

  const undo = (id: string): Promise<Response> => pushReceipt({ deleted_at: null }, undefined, id)

  async function liveBytes(): Promise<number> {
    const res = await call('/receipts/config', {})
    return ((await res.json()) as ReceiptsConfig).usage.storageBytes
  }

  it('cannot be passed by removing, uploading again and undoing every removal', async () => {
    // #given
    setLimit(1)
    const ids = [ID, fileId(2), fileId(3), fileId(4), fileId(5)]
    for (const id of ids.slice(1)) {
      await remove(ids[ids.indexOf(id) - 1])
      await upload(id)
    }

    // #when
    for (const id of ids) await undo(id)

    // #then
    expect(await liveBytes()).toBe(2 * JPEG.byteLength)
  })

  it('says that removed files count until they are erased', async () => {
    // #given
    setLimit(1)
    await remove(ID)
    await upload(fileId(2))
    await remove(fileId(2))

    // #when
    const res = await upload(fileId(3))

    // #then
    expect(res.status).toBe(413)
    expect(await res.json()).toMatchObject({
      error:
        'Receipt storage is full for now. Removed files count until they’re erased after 30 days',
      code: 'storage_full',
    })
  })

  it('lets only one of two uploads at the same moment take the last room', async () => {
    // #given
    setLimit(2)
    await upload(fileId(2))
    await remove(ID)
    await remove(fileId(2))
    await upload(fileId(3))
    await remove(fileId(3))

    // #when
    const results = await Promise.all([upload(fileId(4)), upload(fileId(5))])

    // #then
    expect(results.map((res) => res.status).sort()).toEqual([200, 413])
  })

  it('has room for a replacement after a removal at the limit', async () => {
    // #given
    setLimit(1)
    await remove(ID)

    // #when
    const res = await upload(fileId(2))

    // #then
    expect(res.status).toBe(200)
  })

  it('accepts Undo even when it goes over the limit', async () => {
    // #given
    setLimit(1)
    await remove(ID)
    await upload(fileId(2))

    // #when
    const res = await undo(ID)

    // #then
    expect(res.status).toBe(200)
    expect(await liveBytes()).toBe(2 * JPEG.byteLength)
  })

  it('accepts the same file again when both limits are full', async () => {
    // #given
    setLimit(1)
    await remove(ID)
    await upload(fileId(2))

    // #when
    const res = await upload(fileId(2))

    // #then
    expect(res.status).toBe(200)
  })
})
