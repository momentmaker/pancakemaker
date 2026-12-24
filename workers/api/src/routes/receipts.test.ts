import { beforeEach, describe, expect, it, vi } from 'vitest'
import { sign } from 'hono/jwt'
import type { ReceiptsConfig } from '@pancakemaker/shared'
import app from '../index.js'
import { createTestD1, type TestD1 } from '../test-d1.js'
import { createTestR2, type TestR2 } from '../test-r2.js'

const JWT_SECRET = 'test-secret-key-for-testing'
const ID = '11111111-1111-4111-8111-111111111111'
const OTHER_ID = '22222222-2222-4222-8222-222222222222'
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4])
const PDF = new TextEncoder().encode('%PDF-1.7\n%test')

let d1: TestD1
let r2: TestR2
let env: Record<string, unknown>

beforeEach(() => {
  d1 = createTestD1()
  r2 = createTestR2()
  env = { DB: d1.db, RECEIPTS: r2.bucket, JWT_SECRET }
})

async function request(path: string, init: RequestInit = {}, user = 'user-1'): Promise<Response> {
  const now = Math.floor(Date.now() / 1000)
  const jwt = await sign({ sub: user, iat: now, exp: now + 3600 }, JWT_SECRET)
  return app.request(
    path,
    { ...init, headers: { Authorization: `Bearer ${jwt}`, ...init.headers } },
    env,
  )
}

function upload(id: string, body: Uint8Array, type = 'image/jpeg', user?: string) {
  return request(
    `/receipts/${id}`,
    { method: 'PUT', body: body as BodyInit, headers: { 'Content-Type': type } },
    user,
  )
}

async function config(): Promise<ReceiptsConfig> {
  return (await request('/receipts/config')).json() as Promise<ReceiptsConfig>
}

describe('receipt files', () => {
  it('returns the file that was uploaded', async () => {
    // #given
    await upload(ID, JPEG)

    // #when
    const res = await request(`/receipts/${ID}/file`)

    // #then
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(JPEG)
    expect(res.headers.get('Content-Type')).toBe('image/jpeg')
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff')
    expect(res.headers.get('Cache-Control')).toContain('private')
  })

  it('hides a file from everyone but its owner', async () => {
    // #given
    await upload(ID, JPEG)

    // #then
    expect((await request(`/receipts/${ID}/file`, {}, 'user-2')).status).toBe(404)
  })

  it('refuses to overwrite a file someone else owns', async () => {
    // #given
    await upload(ID, JPEG)

    // #when
    const res = await upload(ID, JPEG, 'image/jpeg', 'user-2')

    // #then
    expect(res.status).toBe(409)
    expect([...r2.objects.keys()]).toEqual([`user-1/${ID}`])
  })

  it('stores and counts a repeated upload once', async () => {
    // #when
    await upload(ID, JPEG)
    const again = await upload(ID, JPEG)

    // #then
    expect(again.status).toBe(200)
    expect((await config()).usage.storageBytes).toBe(JPEG.byteLength)
  })

  it('refuses a different file under an ID that is already used', async () => {
    // #given
    await upload(ID, JPEG)

    // #then
    expect((await upload(ID, new Uint8Array([...JPEG, 9]))).status).toBe(409)
  })

  it('rejects a file whose content does not match its type', async () => {
    expect((await upload(ID, PDF, 'image/jpeg')).status).toBe(415)
  })

  it('rejects a type that is not on the list', async () => {
    const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>')
    expect((await upload(ID, svg, 'image/svg+xml')).status).toBe(415)
  })

  it('rejects a file over 5 MB', async () => {
    const big = new Uint8Array(5 * 1024 * 1024 + 1)
    big.set(JPEG)
    expect((await upload(ID, big)).status).toBe(413)
  })

  it('stops at the storage limit and says how much is used', async () => {
    // #given
    env.RECEIPT_STORAGE_MB = '0.00001'
    await upload(ID, JPEG)

    // #when
    const res = await upload(OTHER_ID, JPEG)

    // #then
    expect(res.status).toBe(413)
    expect(await res.json()).toMatchObject({ code: 'storage_full', used: 8 })
  })

  it('accepts a retry after storage failed', async () => {
    // #given
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    r2.failNextPut()
    const failed = await upload(ID, JPEG)

    // #when
    const retried = await upload(ID, JPEG)

    // #then
    expect(failed.status).toBe(500)
    expect(retried.status).toBe(200)
    expect((await request(`/receipts/${ID}/file`)).status).toBe(200)
    expect((await config()).usage.storageBytes).toBe(JPEG.byteLength)
    logged.mockRestore()
  })

  it('keeps a successful upload when an earlier one of the same file fails', async () => {
    // #given
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const started = Promise.withResolvers<void>()
    const held = Promise.withResolvers<never>()
    vi.spyOn(r2.bucket, 'put').mockImplementationOnce(() => {
      started.resolve()
      return held.promise
    })
    const first = upload(ID, JPEG)
    await started.promise
    const second = await upload(ID, JPEG)

    // #when
    held.reject(new Error('R2 is unavailable'))

    // #then
    expect((await first).status).toBe(500)
    expect(second.status).toBe(200)
    expect((await request(`/receipts/${ID}/file`)).status).toBe(200)
    expect((await config()).usage.storageBytes).toBe(JPEG.byteLength)
    logged.mockRestore()
  })

  it('rejects an ID that is not a UUID', async () => {
    expect((await upload('not-a-uuid', JPEG)).status).toBe(400)
  })

  it.each([
    ['receipts@example.com', 'receipts@example.com'],
    ['', null],
    [undefined, null],
  ])('gives the address for emailed receipts when it’s %j', async (address, expected) => {
    env.INBOX_ADDRESS = address

    expect((await config()).inboxAddress).toBe(expected)
  })

  it('needs a sign-in', async () => {
    expect((await app.request('/receipts/config', {}, env)).status).toBe(401)
  })

  it('reports receipts as unavailable without a bucket', async () => {
    // #given
    delete env.RECEIPTS

    // #then
    expect((await config()).receipts).toBe(false)
    expect((await upload(ID, JPEG)).status).toBe(404)
  })
})
