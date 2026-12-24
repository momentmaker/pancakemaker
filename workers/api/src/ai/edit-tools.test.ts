import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CallToolResult, Client } from '@modelcontextprotocol/client'
import { MAX_CALLS_PER_DAY, type AiAccess } from './connections.js'
import type { AiProps } from './mcp-handler.js'
import {
  addPerson,
  addTestBatch,
  addTestConnection,
  COFFEE,
  connectClient,
  createTestAi,
  useRealCopies,
  type FakeCopy,
  type TestAi,
} from './test-mcp.js'

const NEW_COFFEE = {
  date: '2026-10-05',
  amount: '4.50',
  currency: 'USD',
  category_id: 'category-1',
  panel_id: 'panel-1',
  description: 'Coffee at Corner Cafe',
  tags: ['work'],
  external_id: 'example-bank-1',
  allow_duplicate: true,
}
const CHANGED_COFFEE = {
  id: 'expense-1',
  version: 'version-1',
  date: '2026-10-06',
  amount: '5.00',
  category_id: 'category-2',
  panel_id: 'panel-2',
  description: '',
  tags: [],
}
const REF = { id: 'expense-1', version: 'version-1' }
const MOVED_SERIES = { ...REF, day: 23, stop_after: false }
const OPTIONS = { summary: 'Add October', batch: 'batch-1', preview: true }
const IN_REAL_NAME = ['user-1', 'connection-1'] as const

interface Tool {
  name: string
  method: keyof FakeCopy
  input: Record<string, unknown>
  passedOn: unknown[] // after the person
}

const TOOLS: Tool[] = [
  {
    name: 'add_expenses',
    method: 'addExpenses',
    input: { items: [NEW_COFFEE], ...OPTIONS },
    passedOn: ['connection-1', [NEW_COFFEE], OPTIONS],
  },
  {
    name: 'update_expenses',
    method: 'updateExpenses',
    input: { items: [CHANGED_COFFEE], ...OPTIONS },
    passedOn: ['connection-1', [CHANGED_COFFEE], OPTIONS],
  },
  {
    name: 'delete_expenses',
    method: 'deleteExpenses',
    input: { items: [REF], ...OPTIONS },
    passedOn: ['connection-1', [REF], OPTIONS],
  },
  {
    name: 'update_recurring',
    method: 'updateRecurring',
    input: { items: [MOVED_SERIES], ...OPTIONS },
    passedOn: ['connection-1', [MOVED_SERIES], OPTIONS],
  },
  {
    name: 'create_category',
    method: 'createCategory',
    input: { route: 'business', name: 'Books', ...OPTIONS },
    passedOn: ['connection-1', { route: 'business', name: 'Books' }, OPTIONS],
  },
  {
    name: 'undo_batch',
    method: 'undoOwn',
    input: { batch: 'batch-1' },
    passedOn: ['connection-1', 'batch-1'],
  },
]
const NAMES = TOOLS.map((tool) => tool.name)

let ai: TestAi
let copy: FakeCopy
let props: AiProps
let client: Client

beforeEach(async () => {
  ai = createTestAi()
  copy = ai.copyOf('user-1')
  await addPerson(ai.db, 'user-1')
  props = await addTestConnection(ai.db, ...IN_REAL_NAME, { access: 'edit' })
  client = await connectClient(ai.env, props)
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

async function call(
  name: string,
  args: Record<string, unknown> = {},
  as = client,
): Promise<CallToolResult> {
  return (await as.callTool({ name, arguments: args })) as CallToolResult
}

const texts = (result: CallToolResult): string[] =>
  result.content.flatMap((block) => (block.type === 'text' ? [block.text] : []))

const editTools = async (as = client) =>
  (await as.listTools()).tools.filter((tool) => NAMES.includes(tool.name))

const setAccess = (access: AiAccess): Promise<unknown> =>
  ai.db.prepare('UPDATE ai_connections SET access = ?').bind(access).run()

const remoteError = (name: string, message: string): Error =>
  Object.assign(new Error(message), { name })

const edits = (): unknown[] => TOOLS.flatMap(({ method }) => copy[method].mock.calls)

describe('the edit tools', () => {
  it('are six, and those that do more than add say so', async () => {
    // #then
    expect(
      (await editTools()).map(({ name, annotations }) => [
        name,
        annotations?.readOnlyHint,
        annotations?.destructiveHint,
        annotations?.openWorldHint,
      ]),
    ).toEqual([
      ['add_expenses', false, false, false],
      ['update_expenses', false, true, false],
      ['delete_expenses', false, true, false],
      ['update_recurring', false, true, false],
      ['create_category', false, false, false],
      ['undo_batch', false, true, false],
    ])
  })

  it('say that adding again adds more', async () => {
    const [add] = await editTools()
    expect(add.annotations?.idempotentHint).toBe(false)
  })

  it('describe every input', async () => {
    // #given
    type Schema = {
      description?: string
      properties?: Record<string, Schema>
      items?: Schema
    }
    const undescribed = (path: string, schema: Schema): string[] => [
      ...Object.entries(schema.properties ?? {}).flatMap(([field, inner]) => [
        ...(inner.description ? [] : [`${path}.${field}`]),
        ...undescribed(`${path}.${field}`, inner),
      ]),
      ...(schema.items ? undescribed(path, schema.items) : []),
    ]

    // #when
    const missing = (await editTools()).flatMap((tool) =>
      undescribed(tool.name, tool.inputSchema as Schema),
    )

    // #then
    expect(missing).toEqual([])
  })

  it.each(TOOLS)(
    '$name passes its input on for the person and connection of the token',
    async ({ name, method, input, passedOn }) => {
      // #given
      const answer = { status: 'saved', batch: 'batch-1' }
      copy[method].mockResolvedValue(answer)

      // #when
      const result = await call(name, input)

      // #then
      expect(copy[method].mock.calls).toEqual([
        [expect.objectContaining({ id: 'user-1' }), ...passedOn],
      ])
      expect([result.isError, texts(result)]).toEqual([undefined, [JSON.stringify(answer)]])
    },
  )

  it.each([
    [0, []],
    [1, [expect.stringContaining('1 later recurring charge has values from before this undo')]],
    [2, [expect.stringContaining('2 later recurring charges have values from before this undo')]],
  ])('say after an undo when %i later charges are left', async (later_charges, notes) => {
    // #given
    const result = { undone: 1, kept: [], receipts_erased: 0, later_charges }
    copy.undoOwn.mockResolvedValue(result)

    // #then
    expect(texts(await call('undo_batch', { batch: 'batch-1' }))).toEqual([
      JSON.stringify(result),
      ...notes,
    ])
  })

  it('say that an undo stops waiting for files even when every change is kept', async () => {
    const undo = (await editTools()).find(({ name }) => name === 'undo_batch')
    expect(undo?.description).toContain(
      'if that is every change and the batch waits for no receipt files, nothing is saved',
    )
    expect(undo?.description).toContain('stopped_waiting counts them')
  })

  it('say that a receipt stays with an added expense that was changed', async () => {
    const undo = (await editTools()).find(({ name }) => name === 'undo_batch')
    expect(undo?.description).toContain('keeps the receipts the batch added to it')
  })

  it('leave out what was not given', async () => {
    // #given
    const { date, amount, currency, category_id } = NEW_COFFEE
    const item = { date, amount, currency, category_id }
    copy.addExpenses.mockResolvedValue({})

    // #when
    await call('add_expenses', { items: [item], summary: 'Add October' })

    // #then
    expect(copy.addExpenses).toHaveBeenCalledWith(expect.anything(), 'connection-1', [item], {
      summary: 'Add October',
    })
  })

  it.each<[string, string, Record<string, unknown>]>([
    ...TOOLS.map(({ name, input }): [string, string, Record<string, unknown>] => [
      name,
      'user_id',
      { ...input, user_id: 'user-2' },
    ]),
    ['add_expenses', 'connection_id', { ...TOOLS[0].input, connection_id: 'connection-2' }],
    ['add_expenses', 'categoryId', { items: [{ ...NEW_COFFEE, categoryId: 'category-2' }] }],
    ['update_expenses', 'currency', { items: [{ ...CHANGED_COFFEE, currency: 'EUR' }] }],
    ['delete_expenses', 'reason', { items: [{ ...REF, reason: 'Twice' }] }],
    ['update_recurring', 'date', { items: [{ ...MOVED_SERIES, date: '2026-11-23' }] }],
  ])('%s refuses the unknown field %s', async (name, field, input) => {
    // #when
    const result = await call(name, input)

    // #then
    expect(result.isError).toBe(true)
    expect(texts(result)[0]).toMatch(new RegExp(`\\b${field}\\b`))
    expect(edits()).toEqual([])
  })

  it.each(['add_expenses', 'update_expenses', 'delete_expenses', 'update_recurring'])(
    '%s takes 1 to 100 items',
    async (name) => {
      // #given
      const { method, input } = TOOLS.find((tool) => tool.name === name)!
      const [item] = input.items as unknown[]
      copy[method].mockResolvedValue({})
      const withItems = async (count: number): Promise<boolean> =>
        (await call(name, { items: Array(count).fill(item) })).isError ?? false

      // #then
      expect([await withItems(0), await withItems(100), await withItems(101)]).toEqual([
        true,
        false,
        true,
      ])
    },
  )

  it.each([0, 29, 2.5])('update_recurring refuses day %d', async (day) => {
    const { isError } = await call('update_recurring', { items: [{ ...REF, day }] })
    expect([isError, edits()]).toEqual([true, []])
  })

  it.each(TOOLS)('$name passes on what the copy says about it', async ({ name, method, input }) => {
    // #given
    const message = 'This batch can’t be continued'
    copy[method].mockRejectedValue(remoteError('InvalidEditError', message))

    // #when
    const result = await call(name, input)

    // #then
    expect([result.isError, texts(result)]).toEqual([true, [message]])
  })

  it.each(TOOLS)(
    '$name says it may have been saved after an unexpected error, and logs only its name',
    async ({ name, method, input }) => {
      // #given
      const log = vi.spyOn(console, 'error').mockImplementation(() => {})
      copy[method].mockRejectedValue(remoteError('RangeError', 'Corner Cafe 4.50 a@example.com'))

      // #when
      const result = await call(name, input)

      // #then
      expect([result.isError, texts(result)]).toEqual([
        true,
        [
          'Something went wrong. Check list_activity before trying again, because it may have been saved.',
        ],
      ])
      expect(log.mock.calls).toEqual([['An AI tool failed', { tool: name, error: 'RangeError' }]])
    },
  )

  it('are still there when the calls of today are used up, and say so', async () => {
    // #given
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-31T21:30:00.000Z') })
    await ai.db
      .prepare('INSERT INTO ai_usage (user_id, day, calls) VALUES (?, ?, ?)')
      .bind('user-1', '2026-12-31', MAX_CALLS_PER_DAY)
      .run()

    // #when
    const results = await Promise.all(TOOLS.map(({ name, input }) => call(name, input)))

    // #then
    expect((await editTools()).map((tool) => tool.name)).toEqual(NAMES)
    expect(new Set(results.flatMap(texts))).toEqual(
      new Set(['Today’s limit of 5,000 calls is used up. It resets at 2027-01-01T00:00:00Z.']),
    )
    expect(edits()).toEqual([])
  })
})

describe('a connection that can only read', () => {
  beforeEach(() => setAccess('read'))

  it('is not shown the edit tools', async () => {
    expect(await editTools()).toEqual([])
  })

  it.each(TOOLS)('can’t call $name by its name', async ({ name, input }) => {
    // #then
    await expect(call(name, input)).rejects.toThrow(`Tool ${name} not found`)
    expect(edits()).toEqual([])
  })

  it.each(TOOLS)(
    'can’t call $name when today’s calls are used up either',
    async ({ name, input }) => {
      // #given
      await ai.db.prepare('UPDATE ai_usage SET calls = ?').bind(MAX_CALLS_PER_DAY).run()

      // #then
      await expect(call(name, input)).rejects.toThrow(`Tool ${name} not found`)
    },
  )

  it('can edit from the next call on once its access is raised', async () => {
    // #given
    copy.undoOwn.mockResolvedValue({})

    // #when
    await setAccess('edit')

    // #then
    expect((await call('undo_batch', { batch: 'batch-1' })).isError).toBeUndefined()
  })
})

describe('another person’s batch', () => {
  let theirs: Client

  beforeEach(async () => {
    useRealCopies(ai.env)
    const change = { table: 'expenses', id: 'expense-1', before: null, after: COFFEE } as const
    await addTestBatch(ai.db, props, 'batch-1', [change])
    await addPerson(ai.db, 'user-2')
    const other = await addTestConnection(ai.db, 'user-2', 'connection-2', { access: 'edit' })
    theirs = await connectClient(ai.env, other)
  })

  it('isn’t listed', async () => {
    const [listed] = texts(await call('list_activity', {}, theirs))
    expect(JSON.parse(listed)).toEqual({ batches: [], next_cursor: null })
  })

  it.each(['list_activity', 'undo_batch'])('can’t be reached with %s', async (name) => {
    // #when
    const result = await call(name, { batch: 'batch-1' }, theirs)

    // #then
    expect([result.isError, texts(result)]).toEqual([true, ['No batch has this ID']])
  })

  it('can be undone by the connection that started it', async () => {
    const [undone] = texts(await call('undo_batch', { batch: 'batch-1' }))
    expect(JSON.parse(undone)).toEqual({
      undone: 1,
      kept: [],
      receipts_erased: 0,
      later_charges: 0,
      stopped_waiting: 0,
    })
  })
})
