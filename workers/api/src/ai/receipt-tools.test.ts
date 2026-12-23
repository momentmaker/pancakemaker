import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CallToolResult, Client } from '@modelcontextprotocol/client'
import { MAX_CALLS_PER_DAY } from './connections.js'
import type { AiProps } from './mcp-handler.js'
import type { ExpectResult } from './plan-expected.js'
import { readUploadLink } from './receipt-links.js'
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

const ITEM = {
  expense_id: 'expense-1',
  file_name: 'cafe.jpg',
  vendor: 'Corner Cafe',
  date: '2026-10-05',
  total: '4.50',
  currency: 'USD',
  extra: true,
}
const OPTIONS = { summary: 'Add October receipts', batch: 'batch-1', preview: false }
const NO_RECEIPTS =
  'This server doesn’t keep receipts. You can still add and change expenses without them.'
const UPLOADS = `${API_URL}/ai/uploads/`

const expected = (overrides: Partial<ExpectResult> = {}): ExpectResult => ({
  status: 'saved',
  batch: 'batch-1',
  receipts: [
    { item: 0, id: 'receipt-1', expense_id: 'expense-1', file_name: 'cafe.jpg' },
    { item: 2, id: 'receipt-2', expense_id: 'expense-2', file_name: 'shoes.pdf' },
  ],
  skipped: [{ item: 1, id: 'receipt-3', reason: 'already_received' }],
  problems: [],
  ...overrides,
})

let ai: TestAi
let copy: FakeCopy
let props: AiProps
let client: Client

beforeEach(async () => {
  ai = createTestAi()
  copy = ai.copyOf('user-1')
  await addPerson(ai.db, 'user-1')
  props = await addTestConnection(ai.db, 'user-1', 'connection-1', { access: 'edit' })
  client = await connectClient(ai.env, props)
})

afterEach(() => {
  vi.restoreAllMocks()
})

const expectReceipts = async (
  args: Record<string, unknown> = { items: [ITEM], ...OPTIONS },
): Promise<CallToolResult> =>
  (await client.callTool({ name: 'expect_receipts', arguments: args })) as CallToolResult

const textOf = (result: CallToolResult): string => {
  const [block] = result.content
  return block.type === 'text' ? block.text : ''
}

const json = (result: CallToolResult): Record<string, unknown> => JSON.parse(textOf(result))

const tool = async () =>
  (await client.listTools()).tools.find(({ name }) => name === 'expect_receipts')

describe('expect_receipts', () => {
  it('passes its input on for the person and connection of the token', async () => {
    // #given
    copy.expectReceipts.mockResolvedValue(expected())

    // #when
    await expectReceipts()

    // #then
    expect(copy.expectReceipts.mock.calls).toEqual([
      [expect.objectContaining({ id: 'user-1' }), 'connection-1', [ITEM], OPTIONS],
    ])
  })

  it('gives each receipt a link, and the page and the space left', async () => {
    // #given
    await addFile(ai, 'user-1', 'receipt-9', 'image/jpeg', new Uint8Array(100))
    ai.env.RECEIPT_STORAGE_MB = '1'
    copy.expectReceipts.mockResolvedValue(expected())

    // #when
    const result = json(await expectReceipts())

    // #then
    const link = expect.stringContaining(UPLOADS)
    const { receipts, ...rest } = expected()
    expect(result).toEqual({
      ...rest,
      receipts: receipts.map((receipt) => ({ ...receipt, upload_link: link })),
      links_last_minutes: 15,
      page: 'https://app.example.com/receipts/from-ai/batch-1',
      receipt_storage: { used_bytes: 100, left_bytes: 1024 * 1024 - 100 },
    })
  })

  it('makes each link for its own receipt, person and connection', async () => {
    // #given
    copy.expectReceipts.mockResolvedValue(expected())

    // #when
    const { receipts } = json(await expectReceipts()) as { receipts: { upload_link: string }[] }

    // #then
    const links = receipts.map(({ upload_link }) => upload_link.slice(UPLOADS.length))
    expect(await Promise.all(links.map((token) => readUploadLink(JWT_SECRET, token)))).toEqual(
      ['receipt-1', 'receipt-2'].map((expectedId) => ({
        userId: 'user-1',
        connectionId: 'connection-1',
        expectedId,
      })),
    )
  })

  it.each<[string, Partial<ExpectResult>]>([
    ['a preview', { status: 'preview', batch: null }],
    ['an answer that saved nothing', { status: 'nothing_saved', batch: null, receipts: [] }],
  ])('gives no links and no page with %s', async (_name, overrides) => {
    // #given
    const result = expected(overrides)
    copy.expectReceipts.mockResolvedValue(result)

    // #then
    expect(json(await expectReceipts())).toEqual({
      ...result,
      receipt_storage: { used_bytes: 0, left_bytes: 1024 * 1024 * 1024 },
    })
  })

  it('says so when the server doesn’t keep receipts, and saves nothing', async () => {
    // #given
    ai.env.RECEIPTS = undefined

    // #when
    const result = await expectReceipts()

    // #then
    expect([result.isError, textOf(result)]).toEqual([true, NO_RECEIPTS])
    expect(copy.expectReceipts).not.toHaveBeenCalled()
  })

  it.each([0, 51])('refuses %i items', async (length) => {
    // #when
    const result = await expectReceipts({ items: Array(length).fill(ITEM) })

    // #then
    expect(result.isError).toBe(true)
    expect(copy.expectReceipts).not.toHaveBeenCalled()
  })

  it('refuses an unknown field', async () => {
    // #when
    const result = await expectReceipts({ items: [{ ...ITEM, receipt_id: 'receipt-1' }] })

    // #then
    expect([result.isError, textOf(result)]).toEqual([true, expect.stringContaining('receipt_id')])
  })

  it('says that it can replace what was asked before, and describes every input', async () => {
    // #given
    const { annotations, inputSchema } = (await tool())!
    type Schema = { description?: string; properties?: Record<string, Schema>; items?: Schema }
    const { items, ...rest } = (inputSchema as Schema).properties!
    const fields = { items, ...rest, ...items.items!.properties }

    // #then
    expect(annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true })
    expect(Object.entries(fields).filter(([, field]) => !field.description)).toEqual([])
  })

  it.each([
    'curl -T FILE "LINK"',
    'JPEG',
    '2,000 pixels',
    '5 MB',
    'page',
    'original file names',
    'new links',
    'don’t share',
    'Send them one after another',
    'list_activity',
    'waiting shows which files are still missing',
    'can have the same name',
    'never a new one',
    'asks which expense it’s for',
    'never has to change a photo first',
    'delete any copies you made',
  ])('is described with %j', async (words) => {
    expect((await tool())?.description).toContain(words)
  })

  it('logs only the name of an unexpected error', async () => {
    // #given
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    copy.expectReceipts.mockRejectedValue(new RangeError('cafe.jpg of Corner Cafe'))

    // #when
    const result = await expectReceipts()

    // #then
    expect(textOf(result)).toBe(
      'Something went wrong. Check list_activity before trying again, because it may have been saved.',
    )
    expect(log.mock.calls).toEqual([
      ['An AI tool failed', { tool: 'expect_receipts', error: 'RangeError' }],
    ])
  })

  it('says when the calls of today are used up', async () => {
    // #given
    await ai.db.prepare('UPDATE ai_usage SET calls = ?').bind(MAX_CALLS_PER_DAY).run()

    // #then
    expect(textOf(await expectReceipts())).toContain('Today’s limit of 5,000 calls is used up.')
    expect(copy.expectReceipts).not.toHaveBeenCalled()
  })

  it('isn’t there for a connection that can only read', async () => {
    // #given
    await ai.db.prepare("UPDATE ai_connections SET access = 'read'").bind().run()

    // #then
    expect(await tool()).toBeUndefined()
    await expect(expectReceipts()).rejects.toThrow('Tool expect_receipts not found')
  })
})

describe.each([
  {
    name: 'link_receipt',
    method: 'linkReceipt' as const,
    item: {
      receipt_id: 'receipt-1',
      expense_id: 'expense-1',
      version: 'version-1',
      from_expense_id: 'expense-2',
      vendor: 'Corner Cafe',
      date: '2026-10-05',
      total: '4.50',
      currency: 'USD',
      extra: true,
    },
    words: [
      'list_receipts',
      'from_expense_id',
      'extra',
      'no_change',
      'stops waiting',
      'search_expenses',
      'preview',
    ],
  },
  {
    name: 'remove_receipt',
    method: 'removeReceipt' as const,
    item: { receipt_id: 'receipt-1', expense_id: 'expense-1', version: 'version-1' },
    words: ['30 days', 'link_receipt', 'current'],
  },
])('$name', ({ name, method, item, words }) => {
  const call = async (args: Record<string, unknown> = {}): Promise<CallToolResult> =>
    (await client.callTool({
      name,
      arguments: { ...item, ...OPTIONS, ...args },
    })) as CallToolResult
  const found = async () => (await client.listTools()).tools.find((each) => each.name === name)

  it('passes its input on for the person and connection of the token', async () => {
    // #given
    const result = { status: 'saved', batch: 'batch-1' }
    copy[method].mockResolvedValue(result)

    // #then
    expect(json(await call())).toEqual(result)
    expect(copy[method].mock.calls).toEqual([
      [expect.objectContaining({ id: 'user-1' }), 'connection-1', item, OPTIONS],
    ])
  })

  it('refuses an unknown field', async () => {
    // #when
    const result = await call({ user_id: 'user-2' })

    // #then
    expect([result.isError, textOf(result)]).toEqual([true, expect.stringContaining('user_id')])
    expect(copy[method]).not.toHaveBeenCalled()
  })

  it('says so when the server doesn’t keep receipts, and saves nothing', async () => {
    // #given
    ai.env.RECEIPTS = undefined

    // #when
    const result = await call()

    // #then
    expect([result.isError, textOf(result)]).toEqual([true, NO_RECEIPTS])
    expect(copy[method]).not.toHaveBeenCalled()
  })

  it('says that it does more than add, and describes itself and every input', async () => {
    // #given
    const { annotations, description, inputSchema } = (await found())!
    const fields = inputSchema.properties as Record<string, { description?: string }>

    // #then
    expect(annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true })
    expect(Object.keys(fields).sort()).toEqual(
      [...Object.keys(item), ...Object.keys(OPTIONS)].sort(),
    )
    expect(Object.entries(fields).filter(([, field]) => !field.description)).toEqual([])
    for (const word of words) expect(description).toContain(word)
  })

  it('logs only the name of an unexpected error', async () => {
    // #given
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    copy[method].mockRejectedValue(new RangeError('4.50 at Corner Cafe'))

    // #when
    const result = await call()

    // #then
    expect(textOf(result)).toContain('Check list_activity before trying again')
    expect(log.mock.calls).toEqual([['An AI tool failed', { tool: name, error: 'RangeError' }]])
  })

  it('says when the calls of today are used up', async () => {
    // #given
    await ai.db.prepare('UPDATE ai_usage SET calls = ?').bind(MAX_CALLS_PER_DAY).run()

    // #then
    expect(textOf(await call())).toContain('Today’s limit of 5,000 calls is used up.')
    expect(copy[method]).not.toHaveBeenCalled()
  })

  it('isn’t there for a connection that can only read', async () => {
    // #given
    await ai.db.prepare("UPDATE ai_connections SET access = 'read'").bind().run()

    // #then
    expect(await found()).toBeUndefined()
    await expect(call()).rejects.toThrow(`Tool ${name} not found`)
  })
})
