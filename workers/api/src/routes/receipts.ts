import { Hono } from 'hono'
import {
  MAX_RECEIPT_BYTES,
  type ReceiptContentType,
  type ReceiptsConfig,
} from '@pancakemaker/shared'
import type { AppEnv } from '../types.js'
import { requireAuth } from '../middleware/auth.js'
import { detectContentType, receiptKey, receiptLimits, storageUsed } from '../lib/receipt-files.js'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

interface ReceiptFile {
  user_id: string
  content_type: ReceiptContentType
  byte_size: number
  deleted_at: string | null
}

function findFile(db: D1Database, id: string): Promise<ReceiptFile | null> {
  return db
    .prepare('SELECT user_id, content_type, byte_size, deleted_at FROM receipt_files WHERE id = ?')
    .bind(id)
    .first<ReceiptFile>()
}

function megabytes(bytes: number): string {
  return `${Math.round(bytes / 1024 / 1024).toLocaleString('en-US')} MB`
}

export const receiptRoutes = new Hono<AppEnv>()

receiptRoutes.use('/*', requireAuth)

receiptRoutes.get('/config', async (c) => {
  const limits = receiptLimits(c.env)
  const available = Boolean(c.env.RECEIPTS)
  const config: ReceiptsConfig = {
    receipts: available,
    scanning: available && Boolean(c.env.ANTHROPIC_API_KEY),
    limits: {
      scansPerMonth: limits.scansPerUserMonth,
      storageBytes: limits.storageBytes,
      fileBytes: MAX_RECEIPT_BYTES,
    },
    usage: {
      scansThisMonth: 0,
      storageBytes: available ? await storageUsed(c.env.DB, c.get('userId')) : 0,
    },
  }
  return c.json(config)
})

receiptRoutes.use('/:id/*', async (c, next) => {
  if (!c.env.RECEIPTS) {
    return c.json({ error: 'Receipts are not set up on this server', code: 'receipts_off' }, 404)
  }
  if (!UUID.test(c.req.param('id'))) return c.json({ error: 'Invalid receipt ID' }, 400)
  await next()
})

receiptRoutes.put('/:id', async (c) => {
  const bucket = c.env.RECEIPTS!
  const db = c.env.DB
  const id = c.req.param('id')
  const userId = c.get('userId')

  if (Number(c.req.header('Content-Length') ?? 0) > MAX_RECEIPT_BYTES) {
    return c.json({ error: 'Files can be up to 5 MB', code: 'too_large' }, 413)
  }
  const bytes = await c.req.arrayBuffer()
  if (bytes.byteLength > MAX_RECEIPT_BYTES) {
    return c.json({ error: 'Files can be up to 5 MB', code: 'too_large' }, 413)
  }
  const contentType = detectContentType(new Uint8Array(bytes))
  if (!contentType || contentType !== c.req.header('Content-Type')) {
    return c.json({ error: 'Use a JPEG, PNG, WebP or PDF file', code: 'wrong_type' }, 415)
  }

  let file = await findFile(db, id)
  let reserved = false
  if (!file) {
    const { storageBytes } = receiptLimits(c.env)
    const row = await db
      .prepare(
        `INSERT INTO receipt_files (id, user_id, content_type, byte_size, created_at)
         SELECT ?, ?, ?, ?, ?
         WHERE (SELECT COALESCE(SUM(byte_size), 0) FROM receipt_files
                WHERE user_id = ? AND deleted_at IS NULL) + ? <= ?
         ON CONFLICT(id) DO NOTHING
         RETURNING id`,
      )
      .bind(
        id,
        userId,
        contentType,
        bytes.byteLength,
        new Date().toISOString(),
        userId,
        bytes.byteLength,
        storageBytes,
      )
      .first<{ id: string }>()
    reserved = row !== null
    file = await findFile(db, id)
    if (!file) {
      const used = await storageUsed(db, userId)
      return c.json(
        {
          error: `Receipt storage is full. ${megabytes(used)} of ${megabytes(storageBytes)} is used`,
          code: 'storage_full',
          used,
          limit: storageBytes,
        },
        413,
      )
    }
  }

  if (
    file.user_id !== userId ||
    file.content_type !== contentType ||
    file.byte_size !== bytes.byteLength
  ) {
    return c.json({ error: 'This receipt ID is already used', code: 'id_taken' }, 409)
  }

  const key = receiptKey(userId, id)
  if (!reserved && (await bucket.head(key))) return c.json({ ok: true })
  try {
    await bucket.put(key, bytes, { httpMetadata: { contentType } })
  } catch (error) {
    if (reserved) await db.prepare('DELETE FROM receipt_files WHERE id = ?').bind(id).run()
    throw error
  }
  return c.json({ ok: true })
})

receiptRoutes.get('/:id/file', async (c) => {
  const id = c.req.param('id')
  const userId = c.get('userId')
  const file = await findFile(c.env.DB, id)
  const object = file?.user_id === userId ? await c.env.RECEIPTS!.get(receiptKey(userId, id)) : null
  if (!file || !object) return c.json({ error: 'Receipt not found' }, 404)
  return new Response(object.body, {
    headers: {
      'Content-Type': file.content_type,
      'Content-Length': String(file.byte_size),
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, max-age=86400',
      'Content-Security-Policy': "default-src 'none'; sandbox",
    },
  })
})
