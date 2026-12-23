import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CallToolResult, Client } from '@modelcontextprotocol/client'
import { MAX_CALLS_PER_DAY } from './connections.js'
import { putExpected } from './expected-receipts.js'
import { readReceiptLink } from './receipt-links.js'
import type { AiProps } from './mcp-handler.js'
import type { ReceiptDetails } from './reads.js'
import type { Change } from './snapshots.js'
import {
  addFile,
  addPerson,
  addTestBatch,
  addTestConnection,
  API_URL,
  COFFEE,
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
let props: AiProps
let client: Client

beforeEach(async () => {
  ai = createTestAi()
  copy = ai.copyOf('user-1')
  await addPerson(ai.db, 'user-1')
  props = await addTestConnection(ai.db, 'user-1', 'connection-1')
  client = await connectClient(ai.env, props)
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
  it('are six, all marked read-only', async () => {
    // #when
    const { tools } = await client.listTools()

    // #then
    expect(tools.map((tool) => [tool.name, tool.annotations?.readOnlyHint])).toEqual([
      ['get_overview', true],
      ['search_expenses', true],
      ['get_totals', true],
      ['get_receipt', true],
      ['list_receipts', true],
      ['list_activity', true],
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
    ['list_activity', { user_id: 'user-2' }, 'user_id'],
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

describe('list_activity', () => {
  const at = (day: number): Date => new Date(Date.UTC(2026, 9, day))
  const added: Change = { table: 'expenses', id: 'expense-1', before: null, after: COFFEE }
  const changed: Change = {
    table: 'expenses',
    id: 'expense-1',
    before: COFFEE,
    after: { ...COFFEE, amount: 500, category_id: 'category-2', category: 'Coffee' },
  }

  let editor: AiProps

  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: at(8) })
    editor = await addTestConnection(ai.db, 'user-1', 'connection-2', { access: 'edit' })
  })

  it('lists the batches, newest first, with how many changes are not undone', async () => {
    // #given
    await addTestBatch(ai.db, editor, 'batch-1', [added, changed], at(6))
    await addTestBatch(ai.db, editor, 'batch-2', [changed], at(7))
    await ai.db.prepare('UPDATE ai_batch_changes SET undone = 2 WHERE id = 2').bind().run()

    // #when
    const result = await call('list_activity')

    // #then
    const batch = {
      app: 'Example AI',
      summary: 'Tidy October',
      undone_at: null,
      waiting_receipts: 0,
      can_undo: false,
    }
    expect(firstJson(result)).toEqual({
      batches: [
        { ...batch, id: 'batch-2', created_at: at(7).toISOString(), changes: 1, not_undone: 1 },
        { ...batch, id: 'batch-1', created_at: at(6).toISOString(), changes: 2, not_undone: 1 },
      ],
      next_cursor: null,
    })
  })

  describe('can_undo', () => {
    const HOUR_MS = 60 * 60 * 1000
    const hoursAgo = (hours: number): Date => new Date(at(8).getTime() - hours * HOUR_MS)

    async function canUndo(as: AiProps, args: Record<string, unknown> = {}): Promise<unknown> {
      client = await connectClient(ai.env, as)
      const { batches, batch } = firstJson(await call('list_activity', args)) as {
        batches?: { can_undo: boolean }[]
        batch?: { can_undo: boolean }
      }
      return batches ? batches.map(({ can_undo }) => can_undo) : batch?.can_undo
    }

    it('is true only for batches that this connection started in the last 24 hours', async () => {
      // #given
      const other = await addTestConnection(ai.db, 'user-1', 'connection-3', { access: 'edit' })
      await addTestBatch(ai.db, editor, 'too-old', [added], new Date(hoursAgo(24).getTime() - 1))
      await addTestBatch(ai.db, editor, 'own', [added], hoursAgo(24))
      await addTestBatch(ai.db, other, 'of-another', [added], hoursAgo(1))

      // #then
      expect(await canUndo(editor)).toEqual([false, true, false])
      expect(await canUndo(editor, { batch: 'of-another' })).toBe(false)
      expect(await canUndo(editor, { batch: 'own' })).toBe(true)
      expect(await canUndo(editor, { batch: 'too-old' })).toBe(false)
    })

    it('is false when nothing is left to undo', async () => {
      // #given
      await addTestBatch(ai.db, editor, 'own', [added], hoursAgo(1))
      await ai.db.prepare('UPDATE ai_batch_changes SET undone = 1').bind().run()

      // #then
      expect(await canUndo(editor)).toEqual([false])
    })

    it('is false for a connection that can only read', async () => {
      // #given
      await addTestBatch(ai.db, editor, 'own', [added], hoursAgo(1))
      await ai.db.prepare("UPDATE ai_connections SET access = 'read'").bind().run()

      // #then
      expect(await canUndo(editor)).toEqual([false])
      expect(await canUndo(editor, { batch: 'own' })).toBe(false)
    })
  })

  it('lists the changes of a batch, newest first, with only the fields that differ', async () => {
    // #given
    await addTestBatch(ai.db, editor, 'batch-1', [added, changed], at(6))
    await ai.db.prepare('UPDATE ai_batch_changes SET undone = 2 WHERE id = 1').bind().run()

    // #when
    const result = await call('list_activity', { batch: 'batch-1' })

    // #then
    const { receipts: _none, ...values } = COFFEE
    expect(firstJson(result)).toEqual({
      batch: expect.objectContaining({ id: 'batch-1', changes: 2, not_undone: 1 }),
      changes: [
        {
          type: 'expense',
          kind: 'changed',
          id: 'expense-1',
          version: null,
          before: { amount: '4.50', category_id: 'category-1', category: 'Food' },
          after: { amount: '5.00', category_id: 'category-2', category: 'Coffee' },
          undone: false,
        },
        {
          type: 'expense',
          kind: 'added',
          id: 'expense-1',
          version: null,
          before: null,
          after: { ...values, amount: '4.50' },
          undone: true,
        },
      ],
      next_cursor: null,
    })
  })

  describe('the files a batch waits for', () => {
    const LUNCH = {
      id: 'receipt-1',
      file_name: 'image.jpg',
      extra: false,
      vendor: 'Corner Cafe',
      date: '2026-10-05',
      total: '4.50',
      currency: 'USD',
      expense: {
        id: 'expense-1',
        date: '2026-10-05',
        amount: '4.50',
        currency: 'USD',
        description: 'Lunch',
        category: 'Food',
        receipts: 0,
      },
    }

    async function waitFor(...waiting: object[]): Promise<void> {
      await addTestBatch(ai.db, editor, 'batch-1', [added, changed], at(6))
      const batch = { id: 'batch-1', userId: 'user-1', connectionId: 'connection-2' }
      const rows = waiting.map((_, index) => ({
        id: `receipt-${index}`,
        batch_id: null,
        expense_key: 'expense-1',
        file_name: 'image.jpg',
        vendor: null,
        receipt_date: null,
        total: null,
        currency: null,
        is_extra: 0 as const,
        received_at: null,
      }))
      await putExpected(ai.db, batch, rows, at(6)).run()
      copy.waitingReceipts.mockResolvedValue({ batch: { id: 'batch-1' }, waiting })
    }

    const waitingIn = async (args: Record<string, unknown> = {}): Promise<unknown> =>
      (
        firstJson(await call('list_activity', { batch: 'batch-1', ...args })) as {
          waiting?: unknown
        }
      ).waiting

    it('are listed with the expense of each, and extra only when it is set', async () => {
      // #given
      await waitFor(
        LUNCH,
        { ...LUNCH, extra: true, expense: { ...LUNCH.expense, id: 'expense-2' } },
        { ...LUNCH, file_name: 'gone.jpg', expense: null },
      )

      // #then
      expect(await waitingIn()).toEqual([
        { file_name: 'image.jpg', expense_id: 'expense-1', expense: 'Lunch' },
        { file_name: 'image.jpg', expense_id: 'expense-2', expense: 'Lunch', extra: true },
        { file_name: 'gone.jpg', expense_id: null, expense: null },
      ])
      expect(copy.waitingReceipts.mock.calls).toEqual([
        [expect.objectContaining({ id: 'user-1' }), 'batch-1'],
      ])
    })

    it.each([
      ['50', {}, 50],
      ['limit', { limit: 2 }, 2],
    ])('are at most %s', async (_name, args, length) => {
      // #given
      await waitFor(...Array(51).fill(LUNCH))

      // #then
      expect(await waitingIn(args)).toHaveLength(length)
    })

    it('are only on the first page', async () => {
      // #given
      await waitFor(LUNCH)
      const first = firstJson(await call('list_activity', { batch: 'batch-1', limit: 1 }))

      // #then
      expect(await waitingIn({ cursor: (first as { next_cursor: string }).next_cursor })).toBe(
        undefined,
      )
    })

    it('are not read when it waits for none', async () => {
      // #given
      await addTestBatch(ai.db, editor, 'batch-1', [added], at(6))

      // #then
      expect(await waitingIn()).toBe(undefined)
      expect(copy.waitingReceipts).not.toHaveBeenCalled()
    })

    it.each([
      'the first page also has waiting',
      'up to limit',
      'extra',
      'More follow once these have arrived, or with a higher limit',
    ])('are described with %j', async (words) => {
      const { tools } = await client.listTools()
      expect(tools.find(({ name }) => name === 'list_activity')?.description).toContain(words)
    })
  })

  it.each([
    ['batches', {}, 'batch-1'],
    ['changes', { batch: 'batch-2' }, 'expense-1'],
  ])('gives the next page of %s', async (field, args, last) => {
    // #given
    await addTestBatch(ai.db, editor, 'batch-1', [added], at(6))
    await addTestBatch(ai.db, editor, 'batch-2', [added, { ...added, id: 'expense-2' }], at(7))
    const page = async (cursor?: string): Promise<Record<string, unknown>> =>
      firstJson(
        await call('list_activity', { ...args, limit: 1, ...(cursor ? { cursor } : {}) }),
      ) as Record<string, unknown>

    // #when
    const second = await page((await page()).next_cursor as string)

    // #then
    expect([second[field], second.next_cursor]).toEqual([
      [expect.objectContaining({ id: last })],
      null,
    ])
  })

  it('refuses the cursor of another list', async () => {
    // #given
    await addTestBatch(ai.db, editor, 'batch-1', [added], at(6))

    // #when
    const result = await call('list_activity', { batch: 'batch-1', cursor: '2026-10-06|batch-1' })

    // #then
    expect([result.isError, texts(result)]).toEqual([
      true,
      ['cursor must be a next_cursor from an earlier page'],
    ])
  })
})
