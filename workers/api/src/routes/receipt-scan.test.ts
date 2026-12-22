import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { sign } from 'hono/jwt'
import type { ReceiptsConfig } from '@pancakemaker/shared'
import app from '../index.js'
import { createTestD1 } from '../test-d1.js'
import { createTestR2 } from '../test-r2.js'

const JWT_SECRET = 'test-secret-key-for-testing'
const ID = '11111111-1111-4111-8111-111111111111'
const PDF_ID = '22222222-2222-4222-8222-222222222222'
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0])
const PDF = new TextEncoder().encode('%PDF-1.7')
const SCAN = {
  is_receipt: true,
  vendor: 'Corner Cafe',
  date: '2026-01-05',
  total: '12.50',
  currency: 'USD',
  sales_tax: '1.00',
  description: 'Lunch',
  category: 'Business / Meals',
  unclear: ['date'],
}

interface Sent {
  url: string
  body: Record<string, unknown>
}

let env: Record<string, unknown>
let sent: Sent[]
let reply: { status?: number; body?: unknown; stop_reason?: string; tokens?: number }

beforeEach(async () => {
  env = {
    DB: createTestD1().db,
    RECEIPTS: createTestR2().bucket,
    JWT_SECRET,
    ANTHROPIC_API_KEY: 'test-key',
  }
  sent = []
  reply = { body: SCAN }
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input)
    sent.push({ url, body: JSON.parse(String(init?.body)) as Record<string, unknown> })
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
      })
    if (url.includes('count_tokens')) return json({ input_tokens: reply.tokens ?? 3000 })
    if (reply.status) {
      return json({ type: 'error', error: { type: 'x', message: 'no' } }, reply.status)
    }
    const text = typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body)
    return json({
      id: 'msg_1',
      type: 'message',
      role: 'assistant',
      model: 'claude-haiku-5-5',
      content: [{ type: 'text', text }],
      stop_reason: reply.stop_reason ?? 'end_turn',
      stop_sequence: null,
      usage: { input_tokens: 3000, output_tokens: 200 },
    })
  })
  await upload(ID, JPEG, 'image/jpeg')
  await upload(PDF_ID, PDF, 'application/pdf')
})

afterEach(() => {
  vi.restoreAllMocks()
})

async function call(path: string, init: RequestInit = {}, user = 'user-1'): Promise<Response> {
  const now = Math.floor(Date.now() / 1000)
  const jwt = await sign({ sub: user, iat: now, exp: now + 3600 }, JWT_SECRET)
  return app.request(
    path,
    { ...init, headers: { Authorization: `Bearer ${jwt}`, ...init.headers } },
    env,
  )
}

function upload(id: string, bytes: Uint8Array, type: string): Promise<Response> {
  return call(`/receipts/${id}`, {
    method: 'PUT',
    body: bytes as BodyInit,
    headers: { 'Content-Type': type },
  })
}

function scan(id = ID, user?: string): Promise<Response> {
  return call(
    `/receipts/${id}/scan`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ categories: ['Business / Meals', 'Personal / Food'] }),
    },
    user,
  )
}

async function scansUsed(): Promise<number> {
  const config = (await (await call('/receipts/config')).json()) as ReceiptsConfig
  return config.usage.scansThisMonth
}

describe('POST /receipts/:id/scan', () => {
  it('returns the fields it read', async () => {
    // #when
    const body = await (await scan()).json()

    // #then
    expect(body).toEqual({
      status: 'done',
      scan: {
        vendor: 'Corner Cafe',
        date: '2026-01-05',
        total: '12.50',
        currency: 'USD',
        sales_tax: '1.00',
        description: 'Lunch',
        category: 'Business / Meals',
        unclear: ['date'],
      },
    })
  })

  it('sends the image and the categories to Haiku 5.5', async () => {
    // #when
    await scan()

    // #then
    const { body } = sent.at(-1)!
    expect(body.model).toBe('claude-haiku-5-5')
    expect(JSON.stringify(body.messages)).toContain('Business / Meals')
    expect(JSON.stringify(body.messages)).toContain(Buffer.from(JPEG).toString('base64'))
  })

  it('drops a category that is not in the list', async () => {
    // #given
    reply = { body: { ...SCAN, category: 'Business / Invented' } }

    // #when
    const body = (await (await scan()).json()) as { scan: { category: string | null } }

    // #then
    expect(body.scan.category).toBeNull()
  })

  it.each([
    ['is not a receipt', { body: { ...SCAN, is_receipt: false } }],
    ['gets an answer that breaks the schema', { body: { nonsense: true } }],
    ['is refused', { stop_reason: 'refusal', body: '' }],
    ['is cut off', { stop_reason: 'max_tokens', body: '{"is_receipt":' }],
  ])('says it could not read a file that %s, and counts the scan', async (_name, next) => {
    // #given
    reply = next

    // #then
    expect(await (await scan()).json()).toEqual({ status: 'unreadable' })
    expect(await scansUsed()).toBe(1)
  })

  it('gives the scan back when Anthropic fails', async () => {
    // #given
    reply = { status: 401 }

    // #when
    const res = await scan()

    // #then
    expect(res.status).toBe(503)
    expect(await res.json()).toMatchObject({ code: 'scan_unavailable' })
    expect(await scansUsed()).toBe(0)
  })

  it('does not read a PDF that is too long, and gives the scan back', async () => {
    // #given
    reply = { body: SCAN, tokens: 60_001 }

    // #when
    const res = await scan(PDF_ID)

    // #then
    expect(res.status).toBe(422)
    expect(sent.every(({ url }) => url.includes('count_tokens'))).toBe(true)
    expect(await scansUsed()).toBe(0)
  })

  it('holds the monthly limit when scans arrive together', async () => {
    // #given
    env.RECEIPT_SCANS_PER_USER_MONTH = '2'

    // #when
    const statuses = (await Promise.all([scan(), scan(), scan(), scan()])).map((r) => r.status)

    // #then
    expect(statuses.filter((s) => s === 200)).toHaveLength(2)
    expect(statuses.filter((s) => s === 429)).toHaveLength(2)
  })

  it('does not charge the user when the site limit is reached', async () => {
    // #given
    env.RECEIPT_SCANS_PER_DAY = '0'

    // #then
    expect((await scan()).status).toBe(429)
    expect(await scansUsed()).toBe(0)
  })

  it('refuses to scan a file someone else owns', async () => {
    expect((await scan(ID, 'user-2')).status).toBe(404)
    expect(sent).toHaveLength(0)
  })

  it('is unavailable without a key', async () => {
    // #given
    delete env.ANTHROPIC_API_KEY

    // #then
    expect(await (await scan()).json()).toMatchObject({ code: 'scan_off' })
  })
})
