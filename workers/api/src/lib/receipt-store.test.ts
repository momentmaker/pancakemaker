import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MAX_RECEIPT_BYTES } from '@pancakemaker/shared'
import { createTestD1 } from '../test-d1.js'
import { createTestR2, type TestR2 } from '../test-r2.js'
import type { Bindings } from '../types.js'
import { eraseDeletedReceipts, KEEP_DELETED_MS } from './receipt-cleanup.js'
import { readReceiptBody, storeReceiptFile, type FileToStore } from './receipt-store.js'

const ID = '11111111-1111-4111-8111-111111111111'
const OTHER_ID = '22222222-2222-4222-8222-222222222222'
const KEY = `user-1/${ID}`
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4])
const PDF = new TextEncoder().encode('%PDF-1.7\n')
const TEN_BYTES = '0.00001'

const TOO_LARGE = { status: 413, body: { error: 'Files can be up to 5 MB', code: 'too_large' } }
const WRONG_TYPE = {
  status: 415,
  body: { error: 'Use a JPEG, PNG, WebP or PDF file', code: 'wrong_type' },
}
const ID_TAKEN = {
  status: 409,
  body: { error: 'This receipt ID is already used', code: 'id_taken' },
}

function requestWith(body: Uint8Array, headers: Record<string, string> = {}): Request {
  return new Request('https://api.example.com/', {
    method: 'PUT',
    body: body as BodyInit,
    headers,
  })
}

describe('reading a receipt file', () => {
  it('returns the bytes and their type', async () => {
    // #when
    const read = await readReceiptBody(requestWith(JPEG), 'image/jpeg')

    // #then
    expect(read).toEqual({ bytes: JPEG.buffer, contentType: 'image/jpeg' })
  })

  it('refuses a file that says it is too large, without reading it', async () => {
    // #given
    const request = requestWith(JPEG, { 'Content-Length': String(MAX_RECEIPT_BYTES + 1) })

    // #then
    expect(await readReceiptBody(request, 'image/jpeg')).toEqual(TOO_LARGE)
    expect(request.bodyUsed).toBe(false)
  })

  it('refuses a file that turns out to be too large', async () => {
    // #given
    const big = new Uint8Array(MAX_RECEIPT_BYTES + 1)
    big.set(JPEG)

    // #then
    expect(await readReceiptBody(requestWith(big), 'image/jpeg')).toEqual(TOO_LARGE)
  })

  it('accepts a file of exactly 5 MB', async () => {
    // #given
    const largest = new Uint8Array(MAX_RECEIPT_BYTES)
    largest.set(JPEG)

    // #then
    expect(await readReceiptBody(requestWith(largest), null)).toMatchObject({
      contentType: 'image/jpeg',
    })
  })

  it.each(['text/plain', null])('refuses text sent as %s', async (declared) => {
    // #given
    const text = new TextEncoder().encode('Corner Cafe')

    // #then
    expect(await readReceiptBody(requestWith(text), declared)).toEqual(WRONG_TYPE)
  })

  it.each(['image/jpeg', '', undefined])('refuses a PDF declared as %j', async (declared) => {
    expect(await readReceiptBody(requestWith(PDF), declared)).toEqual(WRONG_TYPE)
  })

  it('goes by the bytes alone when the declared type is left out', async () => {
    // #given
    const request = requestWith(PDF, { 'Content-Type': 'application/x-www-form-urlencoded' })

    // #then
    expect(await readReceiptBody(request, null)).toMatchObject({ contentType: 'application/pdf' })
  })
})

describe('storing a receipt file', () => {
  let db: D1Database
  let r2: TestR2
  let env: Bindings

  beforeEach(() => {
    db = createTestD1().db
    r2 = createTestR2()
    env = {
      DB: db,
      RECEIPTS: r2.bucket,
      JWT_SECRET: 'test-secret',
      APP_URL: 'https://app.example.com',
      ENVIRONMENT: 'test',
    }
  })

  const jpeg = (changes: Partial<FileToStore> = {}): FileToStore => ({
    userId: 'user-1',
    id: ID,
    bytes: JPEG.buffer,
    contentType: 'image/jpeg',
    ...changes,
  })

  const pdf = (byteSize = PDF.byteLength): FileToStore => {
    const bytes = new Uint8Array(byteSize)
    bytes.set(PDF)
    return jpeg({ bytes: bytes.buffer, contentType: 'application/pdf' })
  }

  async function rows(): Promise<Record<string, unknown>[]> {
    const { results } = await db
      .prepare('SELECT id, user_id, content_type, byte_size, deleted_at FROM receipt_files')
      .bind()
      .all<Record<string, unknown>>()
    return results
  }

  const rowOf = (file: FileToStore): Record<string, unknown> => ({
    id: file.id,
    user_id: file.userId,
    content_type: file.contentType,
    byte_size: file.bytes.byteLength,
    deleted_at: null,
  })

  async function markDeleted(deletedAt: string): Promise<void> {
    await db
      .prepare('UPDATE receipt_files SET deleted_at = ? WHERE id = ?')
      .bind(deletedAt, ID)
      .run()
  }

  describe.each([{ replace: false }, { replace: true }])('with %j', (options) => {
    it('stores a file and its row', async () => {
      // #when
      const refusal = await storeReceiptFile(env, jpeg(), options)

      // #then
      expect(refusal).toBeNull()
      expect(r2.objects.get(KEY)).toEqual(JPEG.buffer)
      expect(await rows()).toEqual([rowOf(jpeg())])
    })

    it('accepts the same file again and counts it once', async () => {
      // #given
      env.RECEIPT_STORAGE_MB = TEN_BYTES
      await storeReceiptFile(env, jpeg(), options)

      // #when
      const refusal = await storeReceiptFile(env, jpeg(), options)

      // #then
      expect(refusal).toBeNull()
      expect(await rows()).toEqual([rowOf(jpeg())])
    })

    it('refuses the ID of another person and changes nothing', async () => {
      // #given
      await storeReceiptFile(env, jpeg())

      // #when
      const refusal = await storeReceiptFile(env, { ...pdf(), userId: 'user-2' }, options)

      // #then
      expect(refusal).toEqual(ID_TAKEN)
      expect(await rows()).toEqual([rowOf(jpeg())])
      expect([...r2.objects]).toEqual([[KEY, JPEG.buffer]])
    })

    it('refuses a new file when the storage is full', async () => {
      // #given
      env.RECEIPT_STORAGE_MB = TEN_BYTES
      await storeReceiptFile(env, jpeg())

      // #when
      const refusal = await storeReceiptFile(env, jpeg({ id: OTHER_ID }), options)

      // #then
      expect(refusal).toEqual({
        status: 413,
        body: {
          error: 'Receipt storage is full. 0 MB of 0 MB is used',
          code: 'storage_full',
          used: 8,
          limit: 10,
        },
      })
      expect(await rows()).toEqual([rowOf(jpeg())])
      expect([...r2.objects.keys()]).toEqual([KEY])
    })

    it('counts removed files up to twice the limit', async () => {
      // #given
      env.RECEIPT_STORAGE_MB = TEN_BYTES
      const removed = jpeg({ id: OTHER_ID, bytes: new ArrayBuffer(15) })
      await storeReceiptFile({ ...env, RECEIPT_STORAGE_MB: '1' }, removed)
      await db.prepare(`UPDATE receipt_files SET deleted_at = '2026-01-01'`).bind().run()

      // #when
      const refusal = await storeReceiptFile(env, jpeg(), options)

      // #then
      expect(refusal?.body).toEqual({
        error:
          'Receipt storage is full for now. Removed files count until they’re erased after 30 days',
        code: 'storage_full',
        used: 0,
        limit: 10,
      })
      expect(r2.objects.has(KEY)).toBe(false)
    })

    it('never writes the bytes before the row', async () => {
      // #given
      vi.spyOn(r2.bucket, 'put').mockRejectedValueOnce(new Error('R2 is unavailable'))

      // #when
      const stored = storeReceiptFile(env, jpeg(), options)

      // #then
      await expect(stored).rejects.toThrow('R2 is unavailable')
      expect(await rows()).toEqual([rowOf(jpeg())])
    })
  })

  it('refuses another file for the same ID', async () => {
    // #given
    await storeReceiptFile(env, jpeg())

    // #when
    const refusal = await storeReceiptFile(env, pdf())

    // #then
    expect(refusal).toEqual(ID_TAKEN)
    expect(await rows()).toEqual([rowOf(jpeg())])
    expect(r2.objects.get(KEY)).toEqual(JPEG.buffer)
  })

  describe('in place of an earlier one', () => {
    beforeEach(async () => {
      env.RECEIPT_STORAGE_MB = TEN_BYTES
      await storeReceiptFile(env, jpeg())
    })

    it('takes over its row and its bytes', async () => {
      // #when
      const refusal = await storeReceiptFile(env, pdf(), { replace: true })

      // #then
      expect(refusal).toBeNull()
      expect(await rows()).toEqual([rowOf(pdf())])
      expect(r2.objects.get(KEY)).toEqual(PDF.buffer)
    })

    it('writes the bytes even when size and type are the same', async () => {
      // #given
      const other = new Uint8Array([...JPEG.slice(0, 7), 9]).buffer

      // #when
      await storeReceiptFile(env, jpeg({ bytes: other }), { replace: true })

      // #then
      expect(r2.objects.get(KEY)).toEqual(other)
    })

    it('leaves the earlier file as it was when the new one is over the limit', async () => {
      // #when
      const refusal = await storeReceiptFile(env, pdf(11), { replace: true })

      // #then
      expect(refusal).toMatchObject({ status: 413, body: { code: 'storage_full', used: 8 } })
      expect(await rows()).toEqual([rowOf(jpeg())])
      expect(r2.objects.get(KEY)).toEqual(JPEG.buffer)
    })

    it('names removed files as the reason when the earlier file is not what fills the storage', async () => {
      // #given
      const removed = jpeg({ id: OTHER_ID, bytes: new ArrayBuffer(12) })
      await storeReceiptFile({ ...env, RECEIPT_STORAGE_MB: '1' }, removed)
      await db
        .prepare(`UPDATE receipt_files SET deleted_at = '2026-01-01' WHERE id = ?`)
        .bind(OTHER_ID)
        .run()

      // #when
      const refusal = await storeReceiptFile(env, pdf(), { replace: true })

      // #then
      expect(refusal?.body.error).toContain('Removed files count')
    })

    it('is finished by sending it again after storing the bytes failed', async () => {
      // #given
      r2.failNextPut()
      await expect(storeReceiptFile(env, pdf(), { replace: true })).rejects.toThrow()

      // #when
      const refusal = await storeReceiptFile(env, pdf(), { replace: true })

      // #then
      expect(refusal).toBeNull()
      expect(await rows()).toEqual([rowOf(pdf())])
      expect(r2.objects.get(KEY)).toEqual(PDF.buffer)
    })

    it('is kept when the earlier one was about to be erased', async () => {
      // #given
      await markDeleted('2026-01-01T00:00:00.000Z')

      // #when
      await storeReceiptFile(env, pdf(), { replace: true })
      await eraseDeletedReceipts(env, new Date(Date.now() + KEEP_DELETED_MS))

      // #then
      expect(await rows()).toEqual([rowOf(pdf())])
      expect(r2.objects.has(KEY)).toBe(true)
    })
  })
})
