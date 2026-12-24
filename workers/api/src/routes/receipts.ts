import Anthropic from '@anthropic-ai/sdk'
import { Hono } from 'hono'
import { MAX_RECEIPT_BYTES, type ReceiptsConfig } from '@pancakemaker/shared'
import type { AppEnv } from '../types.js'
import { requireAuth } from '../middleware/auth.js'
import {
  findFile,
  receiptFileResponse,
  receiptKey,
  receiptLimits,
  storageUsed,
} from '../lib/receipt-files.js'
import { readReceiptBody, storeReceiptFile } from '../lib/receipt-store.js'
import { scanReceipt } from '../lib/scan-receipt.js'
import { giveScanBack, scansThisMonth, takeScan } from '../lib/scan-usage.js'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const MAX_CATEGORIES = 200
const MAX_CATEGORY_LENGTH = 120
const SCAN_TIMEOUT_MS = 60_000

function categoryNames(body: unknown): string[] {
  const list = (body as { categories?: unknown } | null)?.categories
  if (!Array.isArray(list)) return []
  return list
    .filter((name): name is string => typeof name === 'string' && name.length > 0)
    .map((name) => name.replace(/\s+/g, ' ').slice(0, MAX_CATEGORY_LENGTH))
    .slice(0, MAX_CATEGORIES)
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
      scansThisMonth: await scansThisMonth(c.env.DB, c.get('userId'), new Date()),
      storageBytes: available ? await storageUsed(c.env.DB, c.get('userId')) : 0,
    },
    inboxAddress: c.env.INBOX_ADDRESS || null,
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
  const read = await readReceiptBody(c.req.raw, c.req.header('Content-Type'))
  if ('status' in read) return c.json(read.body, read.status)
  const file = { ...read, userId: c.get('userId'), id: c.req.param('id') }
  const refusal = await storeReceiptFile(c.env, file)
  return refusal ? c.json(refusal.body, refusal.status) : c.json({ ok: true })
})

receiptRoutes.get('/:id/file', async (c) => {
  const id = c.req.param('id')
  const userId = c.get('userId')
  const file = await findFile(c.env.DB, id)
  const object = file?.user_id === userId ? await c.env.RECEIPTS!.get(receiptKey(userId, id)) : null
  if (!file || !object) return c.json({ error: 'Receipt not found' }, 404)
  return receiptFileResponse(file, object.body, { 'Cache-Control': 'private, max-age=86400' })
})

receiptRoutes.post('/:id/scan', async (c) => {
  const apiKey = c.env.ANTHROPIC_API_KEY
  if (!apiKey) {
    return c.json({ error: 'Scanning is not set up on this server', code: 'scan_off' }, 503)
  }
  const db = c.env.DB
  const id = c.req.param('id')
  const userId = c.get('userId')
  const categories = categoryNames(await c.req.json().catch(() => null))

  const file = await findFile(db, id)
  const object =
    file?.user_id === userId && file.deleted_at === null
      ? await c.env.RECEIPTS!.get(receiptKey(userId, id))
      : null
  if (!file || !object) return c.json({ error: 'Receipt not found' }, 404)

  const now = new Date()
  const taken = await takeScan(db, userId, receiptLimits(c.env), now)
  if (taken !== 'ok') {
    const error =
      taken === 'user'
        ? 'You’ve used this month’s scans'
        : 'Scanning is busy today. Try again tomorrow'
    return c.json({ error, code: 'scan_limit' }, 429)
  }

  try {
    const client = new Anthropic({ apiKey, maxRetries: 1, timeout: SCAN_TIMEOUT_MS })
    const outcome = await scanReceipt(client, {
      bytes: await object.arrayBuffer(),
      contentType: file.content_type,
      categories,
    })
    if (outcome.status === 'too_long') {
      await giveScanBack(db, userId, now)
      return c.json({ error: 'This PDF is too long to scan', code: 'too_long' }, 422)
    }
    return c.json(outcome)
  } catch (error) {
    await giveScanBack(db, userId, now)
    const status = error instanceof Anthropic.APIError ? error.status : undefined
    console.error('Receipt scan failed', { status })
    return c.json({ error: 'Scanning isn’t working right now', code: 'scan_unavailable' }, 503)
  }
})
