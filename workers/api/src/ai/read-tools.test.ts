import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CallToolResult, Client } from '@modelcontextprotocol/client'
import { MAX_CALLS_PER_DAY } from './connections.js'
import { readReceiptLink } from './receipt-links.js'
import type { ReceiptDetails } from './reads.js'
import {
  addFile,
  addPerson,
  addTestConnection,
  API_URL,
  connectClient,
  createTestAi,
  JWT_SECRET,
  type FakeCopy,
  type TestAi,
} from './test-mcp.js'

const ID = '11111111-1111-4111-8111-111111111111'
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4])
const PDF = new TextEncoder().encode('%PDF-1.7\n%test')
const MEGABYTE = 1024 * 1024
const NOT_ON_SERVER =
  'The file isn’t on the server yet. The device that added it still has to upload it.'
const NOT_AVAILABLE = 'The file isn’t available on the server.'

const DETAILS: ReceiptDetails = {
  id: ID,
  content_type: 'image/jpeg',
  added: '2026-10-05T00:00:00.000Z',
  vendor: 'Corner Cafe',
  date: '2026-10-05',
  total: '12.50',
  currency: 'USD',
  sales_tax: null,
  description: null,
  category_hint: null,
  unclear: [],
  expense_id: 'expense-1',
}

const OVERVIEW = {
  latest_change: '2026-10-05T00:00:00.000Z',
  routes: [],
  tags: [],
  currencies: ['USD'],
  expense_count: 0,
  first_expense_date: null,
  last_expense_date: null,
}

let ai: TestAi
let copy: FakeCopy
let client: Client

beforeEach(async () => {
  ai = createTestAi()
  copy = ai.copyOf('user-1')
  await addPerson(ai.db, 'user-1')
  client = await connectClient(ai.env, await addTestConnection(ai.db, 'user-1', 'connection-1'))
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

async function call(name: string, args: Record<string, unknown> = {}): Promise<CallToolResult> {
  return (await client.callTool({ name, arguments: args })) as CallToolResult
}

const texts = (result: CallToolResult): string[] =>
  result.content.flatMap((block) => (block.type === 'text' ? [block.text] : []))

const firstJson = (result: CallToolResult): unknown => JSON.parse(texts(result)[0])

const images = (result: CallToolResult) => result.content.filter(({ type }) => type === 'image')

// An error keeps only its name and message when it comes from the Durable Object.
const remoteError = (name: string, message: string): Error =>
  Object.assign(new Error(message), { name })

describe('the read tools', () => {
  it('are five, all marked read-only', async () => {
    // #when
    const { tools } = await client.listTools()

    // #then
    expect(tools.map((tool) => [tool.name, tool.annotations?.readOnlyHint])).toEqual([
      ['get_overview', true],
      ['search_expenses', true],
      ['get_totals', true],
      ['get_receipt', true],
      ['list_receipts', true],
    ])
  })

  it('describe every input', async () => {
    // #when
    const { tools } = await client.listTools()

    // #then
    const undescribed = tools.flatMap((tool) =>
      Object.entries(tool.inputSchema.properties ?? {})
        .filter(([, schema]) => !(schema as { description?: string }).description)
        .map(([field]) => `${tool.name}.${field}`),
    )
    expect(undescribed).toEqual([])
  })

  it.each([
    ['search_expenses', { limit: 101 }, 'limit'],
    ['search_expenses', { route: 'holiday' }, 'route'],
    ['search_expenses', { has_receipt: 'yes' }, 'has_receipt'],
    ['search_expenses', { category: 'Coffee' }, 'category'],
    ['get_totals', { group_by: 'week' }, 'group_by'],
    ['get_totals', {}, 'group_by'],
    ['get_receipt', {}, 'id'],
    ['list_receipts', { limit: 0 }, 'limit'],
  ])('%s refuses %j and names %s', async (name, args, field) => {
    // #when
    const result = await call(name, args)

    // #then
    expect(result.isError).toBe(true)
    expect(texts(result)[0]).toMatch(new RegExp(`\\b${field}\\b`))
  })

  it('pass on what the copy says about wrong input', async () => {
    // #given
    copy.search.mockRejectedValue(
      remoteError('InvalidFilterError', 'from must be a date like 2026-01-31'),
    )

    // #when
    const result = await call('search_expenses', { from: 'yesterday' })

    // #then
    expect([result.isError, texts(result)]).toEqual([true, ['from must be a date like 2026-01-31']])
  })

  it.each(['get_overview', 'search_expenses', 'list_receipts'])(
    '%s says to sync first when nothing was synced',
    async (name) => {
      // #given
      const message = 'Open Pancakemaker on a device, sign in and sync first'
      const error = remoteError('NothingSyncedError', message)
      for (const method of [copy.overview, copy.search, copy.trayReceipts]) {
        method.mockRejectedValue(error)
      }

      // #when
      const result = await call(name)

      // #then
      expect([result.isError, texts(result)]).toEqual([true, [message]])
    },
  )

  it('give nothing away about an unexpected error', async () => {
    // #given
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    copy.search.mockRejectedValue(remoteError('RangeError', 'Corner Cafe 12.50 a@example.com'))

    // #when
    const result = await call('search_expenses', { text: 'Corner Cafe' })

    // #then
    expect([result.isError, texts(result)]).toEqual([true, ['Something went wrong']])
    expect(log.mock.calls).toEqual([
      ['An AI tool failed', { tool: 'search_expenses', error: 'RangeError' }],
    ])
  })

  it('say when the daily limit resets', async () => {
    // #given
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-31T21:30:00.000Z') })
    await ai.db
      .prepare('INSERT INTO ai_usage (user_id, day, calls) VALUES (?, ?, ?)')
      .bind('user-1', '2026-12-31', MAX_CALLS_PER_DAY)
      .run()

    // #when
    const result = await call('get_overview')

    // #then
    expect([result.isError, texts(result)]).toEqual([
      true,
      ['Today’s limit of 5,000 calls is used up. It resets at 2027-01-01T00:00:00Z.'],
    ])
    expect(copy.overview).not.toHaveBeenCalled()
  })
})

describe('get_overview', () => {
  it('adds the receipt storage used and left', async () => {
    // #given
    copy.overview.mockResolvedValue(OVERVIEW)
    ai.env.RECEIPT_STORAGE_MB = '1'
    await addFile(ai, 'user-1', ID, 'image/jpeg', JPEG)

    // #then
    expect(firstJson(await call('get_overview'))).toEqual({
      ...OVERVIEW,
      receipt_storage: { used_bytes: 8, left_bytes: MEGABYTE - 8 },
    })
  })

  it('never shows less than nothing left', async () => {
    // #given
    copy.overview.mockResolvedValue(OVERVIEW)
    ai.env.RECEIPT_STORAGE_MB = '0'
    await addFile(ai, 'user-1', ID, 'image/jpeg', JPEG)

    // #then
    expect(firstJson(await call('get_overview'))).toMatchObject({
      receipt_storage: { used_bytes: 8, left_bytes: 0 },
    })
  })

  it('leaves storage out when the server keeps no receipts', async () => {
    // #given
    copy.overview.mockResolvedValue(OVERVIEW)
    ai.env.RECEIPTS = undefined

    // #then
    expect(firstJson(await call('get_overview'))).toEqual(OVERVIEW)
  })
})

describe('search_expenses, get_totals and list_receipts', () => {
  it.each([
    [
      'search_expenses',
      'search',
      { from: '2026-10-01', min_amount: '5', has_receipt: false, limit: 10 },
    ],
    ['get_totals', 'totals', { group_by: 'category', route: 'business' }],
    ['list_receipts', 'trayReceipts', { limit: 5 }],
  ] as const)('%s passes its input on and returns the answer', async (name, method, args) => {
    // #given
    const answer = { example: 'Corner Cafe' }
    copy[method].mockResolvedValue(answer)

    // #when
    const result = await call(name, args)

    // #then
    expect(copy[method]).toHaveBeenCalledWith(expect.objectContaining({ id: 'user-1' }), args)
    expect(firstJson(result)).toEqual(answer)
  })
})

describe('get_receipt', () => {
  it('returns the details, a link and the image', async () => {
    // #given
    copy.receipt.mockResolvedValue(DETAILS)
    await addFile(ai, 'user-1', ID, 'image/jpeg', JPEG)

    // #when
    const result = await call('get_receipt', { id: ID })

    // #then
    const details = firstJson(result) as ReceiptDetails & { file_link: string }
    const { file_link, ...rest } = details
    expect(rest).toEqual(DETAILS)
    const token = file_link.slice(`${API_URL}/ai/files/`.length)
    expect(await readReceiptLink(JWT_SECRET, token)).toEqual({ userId: 'user-1', receiptId: ID })
    expect(images(result)).toEqual([
      { type: 'image', data: Buffer.from(JPEG).toString('base64'), mimeType: 'image/jpeg' },
    ])
  })

  it.each([
    ['a PDF', 'application/pdf', PDF],
    ['an image over 1 MB', 'image/png', new Uint8Array(MEGABYTE + 1)],
  ])('returns %s only as a link', async (_kind, contentType, bytes) => {
    // #given
    copy.receipt.mockResolvedValue(DETAILS)
    await addFile(ai, 'user-1', ID, contentType, bytes)

    // #when
    const result = await call('get_receipt', { id: ID })

    // #then
    expect(firstJson(result)).toHaveProperty('file_link')
    expect(images(result)).toEqual([])
  })

  it('includes an image of exactly 1 MB', async () => {
    // #given
    copy.receipt.mockResolvedValue(DETAILS)
    await addFile(ai, 'user-1', ID, 'image/webp', new Uint8Array(MEGABYTE))

    // #then
    expect(images(await call('get_receipt', { id: ID }))).toHaveLength(1)
  })

  it('says so when the file was not uploaded yet', async () => {
    // #given
    copy.receipt.mockResolvedValue(DETAILS)

    // #when
    const result = await call('get_receipt', { id: ID })

    // #then
    expect(result.isError).toBeFalsy()
    expect(firstJson(result)).toEqual({ ...DETAILS, file_link: null, note: NOT_ON_SERVER })
  })

  it.each([
    ['image/jpeg', JPEG],
    ['application/pdf', PDF],
  ])('says so when a stored %s is missing', async (contentType, bytes) => {
    // #given
    copy.receipt.mockResolvedValue(DETAILS)
    await addFile(ai, 'user-1', ID, contentType, bytes)
    ai.r2.objects.clear()

    // #then
    expect(firstJson(await call('get_receipt', { id: ID }))).toMatchObject({
      file_link: null,
      note: NOT_AVAILABLE,
    })
  })

  it('says so when the server keeps no receipts', async () => {
    // #given
    copy.receipt.mockResolvedValue(DETAILS)
    ai.env.RECEIPTS = undefined

    // #then
    expect(firstJson(await call('get_receipt', { id: ID }))).toMatchObject({
      file_link: null,
      note: NOT_AVAILABLE,
    })
  })

  it('does not find a receipt the copy does not have', async () => {
    // #given
    await addFile(ai, 'user-2', ID, 'image/jpeg', JPEG)

    // #when
    const result = await call('get_receipt', { id: ID })

    // #then
    expect([result.isError, texts(result), images(result)]).toEqual([
      true,
      ['Receipt not found'],
      [],
    ])
  })

  it.each([
    ['another person’s file', 'user-2', null, NOT_ON_SERVER],
    ['a removed file', 'user-1', '2026-10-06T00:00:00.000Z', NOT_AVAILABLE],
  ])('never returns %s', async (_kind, owner, deletedAt, note) => {
    // #given
    copy.receipt.mockResolvedValue(DETAILS)
    await addFile(ai, owner, ID, 'image/jpeg', JPEG)
    await ai.db.prepare('UPDATE receipt_files SET deleted_at = ?').bind(deletedAt).run()

    // #when
    const result = await call('get_receipt', { id: ID })

    // #then
    expect(firstJson(result)).toMatchObject({ file_link: null, note })
    expect(images(result)).toEqual([])
  })
})
