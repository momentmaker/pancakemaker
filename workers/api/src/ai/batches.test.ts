import { describe, it, expect, beforeEach } from 'vitest'
import { appendToLog, type LogEntry } from '../lib/sync-log.js'
import { createTestD1 } from '../test-d1.js'
import {
  addedInBatch,
  changesToUndo,
  earlierAdditions,
  eraseOldBatches,
  findOpenBatch,
  getBatch,
  lastChangesInOtherBatches,
  listBatches,
  listChanges,
  LogMovedError,
  receiptsRemovedInOtherBatches,
  restorableDeletions,
  saveChanges,
  savedToday,
  saveUndo,
  UNDO_DAYS,
  type Amounts,
  type BatchView,
  type EarlierAddition,
  type StoredChange,
} from './batches.js'
import { addConnection } from './connections.js'
import { EditingEndedError, InvalidFilterError } from './errors.js'
import type { Change, ExpenseSnapshot, ReceiptSnapshot } from './snapshots.js'

const USER_ID = 'user-1'
const OTHER_USER_ID = 'user-2'
const CONNECTION_ID = 'connection-1'
const NOW = new Date('2026-03-01T12:00:00.000Z')
const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR
const EMPTY_LOG = ''

let db: D1Database

beforeEach(async () => {
  db = createTestD1().db
  await connect(CONNECTION_ID, USER_ID)
  await connect('connection-2', OTHER_USER_ID)
})

function connect(id: string, userId: string): Promise<void> {
  return addConnection(db, {
    id,
    userId,
    clientId: `client-of-${id}`,
    clientName: 'Example AI',
    redirectHost: 'ai.example.com',
    access: 'edit',
    now: NOW,
  })
}

const after = (ms: number): Date => new Date(NOW.getTime() + ms)

function snapshot(overrides: Partial<ExpenseSnapshot> = {}): ExpenseSnapshot {
  return {
    date: '2026-02-28',
    amount: 1250,
    currency: 'USD',
    description: 'Corner Cafe',
    category_id: 'category-1',
    category: 'Food',
    panel_id: 'panel-1',
    panel: 'Daily',
    route: 'personal',
    tags: ['coffee'],
    receipts: [],
    ...overrides,
  }
}

const added = (id: string): Change => ({
  table: 'expenses',
  id,
  before: null,
  after: snapshot(),
})

const edited = (id: string): Change => ({
  table: 'expenses',
  id,
  before: snapshot(),
  after: snapshot({ amount: 900 }),
})

const deleted = (id: string): Change => ({
  table: 'expenses',
  id,
  before: snapshot(),
  after: null,
})

const RECEIPT: ReceiptSnapshot = {
  expense_key: 'expense-1',
  expense_id: 'expense-1',
  expense: 'Coffee at Corner Cafe',
  vendor: 'Corner Cafe',
  date: null,
  total: null,
  currency: null,
  scan_status: 'done',
  unclear: [],
}

const linked = (id: string): Change => ({
  table: 'receipts',
  id,
  before: { ...RECEIPT, expense_key: null, expense_id: null, expense: null },
  after: RECEIPT,
})

const removed = (id: string): Change => ({ table: 'receipts', id, before: RECEIPT, after: null })

function logEntry(id: string): LogEntry {
  return {
    id,
    table_name: 'expenses',
    record_id: `expense-of-${id}`,
    action: 'create',
    payload: '{}',
    local_timestamp: NOW.toISOString(),
  }
}

async function push(userId: string, id: string): Promise<void> {
  await db.batch(appendToLog(db, userId, [logEntry(id)], NOW.toISOString()))
}

async function cursorOf(userId: string): Promise<string> {
  const row = await db
    .prepare(
      `SELECT server_timestamp || '|' || id AS cursor FROM sync_log
       WHERE user_id = ? ORDER BY server_timestamp DESC, id DESC LIMIT 1`,
    )
    .bind(userId)
    .first<{ cursor: string }>()
  return row?.cursor ?? EMPTY_LOG
}

interface SaveOptions {
  db?: D1Database
  id?: string
  userId?: string
  connectionId?: string
  summary?: string | null
  cursor?: string
  entries?: LogEntry[]
  changes?: Change[]
  now?: Date
}

async function save(options: SaveOptions = {}): Promise<void> {
  const { userId = USER_ID, id = 'batch-1', summary = 'Add February coffees' } = options
  await saveChanges(options.db ?? db, {
    userId,
    cursor: options.cursor ?? (await cursorOf(userId)),
    entries: options.entries ?? [],
    now: options.now ?? NOW,
    batch: { id, connectionId: options.connectionId ?? CONNECTION_ID, summary },
    changes: options.changes ?? [added('expense-1')],
  })
}

interface UndoOptions {
  userId?: string
  batch?: string
  undone?: number[]
  already_gone?: number[]
  cursor?: string
  entries?: LogEntry[]
  now?: Date
}

async function undo(options: UndoOptions = {}): Promise<void> {
  const { userId = USER_ID, batch = 'batch-1', already_gone = [] } = options
  await saveUndo(db, {
    userId,
    cursor: options.cursor ?? (await cursorOf(userId)),
    entries: options.entries ?? [],
    now: options.now ?? NOW,
    batch,
    connectionId: null,
    undone: options.undone ?? (await idsOf(batch)).filter((id) => !already_gone.includes(id)),
    already_gone,
  })
}

async function rowsOf(table: string): Promise<Record<string, unknown>[]> {
  return (await db.prepare(`SELECT * FROM ${table}`).bind().all<Record<string, unknown>>()).results
}

async function everythingSaved(): Promise<Record<string, unknown>> {
  return {
    log: await rowsOf('sync_log'),
    batches: await rowsOf('ai_batches'),
    changes: await rowsOf('ai_batch_changes'),
    usage: await rowsOf('ai_usage'),
  }
}

async function changesOf(batch: string, userId = USER_ID): Promise<StoredChange[]> {
  return (await listChanges(db, userId, batch, { limit: 100 })).changes.reverse()
}

const idsOf = async (batch: string): Promise<number[]> =>
  (await changesOf(batch)).map((change) => change.change_id)

describe('saveChanges', () => {
  it('writes the entries, the batch, its changes and the count together', async () => {
    // #given
    const category: Change = {
      table: 'categories',
      id: 'category-9',
      before: null,
      after: { name: 'Books', color: '#aabbcc', route: 'personal' },
    }
    const changes = [category, added('expense-1'), edited('expense-2'), deleted('expense-3')]

    // #when
    await save({ entries: [logEntry('entry-1'), logEntry('entry-2')], changes })

    // #then
    const log = await rowsOf('sync_log')
    expect(log.map((row) => [row.id, row.user_id, row.server_timestamp !== null])).toEqual([
      ['entry-1', USER_ID, true],
      ['entry-2', USER_ID, true],
    ])
    expect(await getBatch(db, USER_ID, 'batch-1', NOW)).toEqual({
      id: 'batch-1',
      app: 'Example AI',
      summary: 'Add February coffees',
      created_at: NOW.toISOString(),
      undone_at: null,
      changes: 4,
      not_undone: 4,
      waiting_receipts: 0,
      can_undo: true,
    })
    const stored = await changesOf('batch-1')
    expect(stored).toEqual(
      changes.map((change, index) => ({
        ...change,
        change_id: stored[0].change_id + index,
        undone: false,
      })),
    )
    expect(await savedToday(db, USER_ID, NOW)).toEqual({ changes: 4, entries: 2 })
  })

  it('keeps text exactly as it was', async () => {
    // #given
    const description = 'Café "№1" \\ 50% ☕\n\u0000end'

    // #when
    await save({
      changes: [
        { table: 'expenses', id: 'expense-1', before: null, after: snapshot({ description }) },
      ],
    })

    // #then
    const [change] = await changesOf('batch-1')
    expect(change.after).toEqual(snapshot({ description }))
  })

  it('splits changes that are too large for one value, in order', async () => {
    // #given
    const description = 'é'.repeat(12_500)
    const changes = Array.from(
      { length: 100 },
      (_, index): Change => ({
        table: 'expenses',
        id: `expense-${index}`,
        before: snapshot({ description }),
        after: null,
      }),
    )
    const sizes: number[] = []
    const measured = {
      ...db,
      prepare: (sql: string) => ({
        bind: (...values: unknown[]) => {
          sizes.push(...values.map((value) => Buffer.byteLength(String(value))))
          return db.prepare(sql).bind(...values)
        },
      }),
    } as unknown as D1Database

    // #when
    await save({ db: measured, changes })

    // #then
    expect(Math.max(...sizes)).toBeLessThan(1_000_000)
    expect((await changesOf('batch-1')).map(({ id, before }) => ({ id, before }))).toEqual(
      changes.map(({ id, before }) => ({ id, before })),
    )
  })

  it('adds to the calls and changes already counted that day', async () => {
    // #given
    await db
      .prepare('INSERT INTO ai_usage (user_id, day, calls, changes) VALUES (?, ?, 7, 5)')
      .bind(USER_ID, '2026-03-01')
      .run()

    // #when
    await save({
      entries: [logEntry('entry-1')],
      changes: [added('expense-1'), added('expense-2')],
    })

    // #then
    expect(await rowsOf('ai_usage')).toEqual([
      { user_id: USER_ID, day: '2026-03-01', calls: 7, changes: 7, entries: 1 },
    ])
  })

  it('continues a batch without a summary', async () => {
    // #given
    await save({ changes: [added('expense-1')] })

    // #when
    await save({ summary: null, changes: [added('expense-2')], now: after(HOUR) })

    // #then
    expect((await changesOf('batch-1')).map((change) => change.id)).toEqual([
      'expense-1',
      'expense-2',
    ])
    expect(await getBatch(db, USER_ID, 'batch-1', NOW)).toMatchObject({
      summary: 'Add February coffees',
      created_at: NOW.toISOString(),
    })
  })

  it.each([
    ['another person', { userId: OTHER_USER_ID, connectionId: 'connection-2' }],
    ['another connection', { connectionId: 'connection-3' }],
  ])('saves nothing when the batch to continue belongs to %s', async (_name, owner) => {
    // #given
    await connect('connection-3', USER_ID)
    await save()
    const before = await everythingSaved()

    // #when
    const saved = save({ ...owner, summary: null, entries: [logEntry('entry-1')] })

    // #then
    await expect(saved).rejects.toThrow('ai_batch_changes.batch_id')
    expect(await everythingSaved()).toEqual(before)
  })

  it('saves nothing when the batch to continue was undone', async () => {
    // #given
    await save()
    await undo()
    const before = await everythingSaved()

    // #when
    const saved = save({ summary: null, entries: [logEntry('entry-1')] })

    // #then
    await expect(saved).rejects.toThrow('ai_batch_changes.batch_id')
    expect(await everythingSaved()).toEqual(before)
  })

  it.each([
    ['is unknown', 'unknown'],
    ['belongs to another person', 'connection-2'],
  ])('saves nothing when the connection %s', async (_name, connectionId) => {
    // #given
    const before = await everythingSaved()

    // #when
    const saved = save({ connectionId, entries: [logEntry('entry-1')] })

    // #then
    await expect(saved).rejects.toThrow(EditingEndedError)
    expect(await everythingSaved()).toEqual(before)
  })

  it('passes on the error of a failing statement and leaves nothing', async () => {
    // #given
    await push(USER_ID, 'entry-0')
    const before = await everythingSaved()
    const broken = { ...logEntry('entry-2'), action: 'rename' } as unknown as LogEntry

    // #when
    const saved = save({ entries: [logEntry('entry-1'), broken] })

    // #then
    await expect(saved).rejects.toThrow('CHECK constraint failed')
    await expect(saved).rejects.not.toThrow(LogMovedError)
    expect(await everythingSaved()).toEqual(before)
  })
})

describe('the check that the log has not grown', () => {
  const EARLIER_USAGE = { user_id: USER_ID, day: '2026-03-01', calls: 3, changes: 2, entries: 0 }

  async function countEarlierUse(): Promise<void> {
    await db
      .prepare('INSERT INTO ai_usage (user_id, day, calls, changes) VALUES (?, ?, 3, 2)')
      .bind(USER_ID, '2026-03-01')
      .run()
  }

  it('stops a change when a device pushed after the cursor', async () => {
    // #given
    await push(USER_ID, 'entry-0')
    const cursor = await cursorOf(USER_ID)
    await push(USER_ID, 'entry-1')
    const before = await everythingSaved()

    // #when
    const saved = save({ cursor, entries: [logEntry('entry-2')] })

    // #then
    await expect(saved).rejects.toThrow(LogMovedError)
    await expect(saved).rejects.toMatchObject({ name: 'LogMovedError' })
    expect(await everythingSaved()).toEqual(before)
  })

  it('stops a change on a day that was already counted', async () => {
    // #given
    await countEarlierUse()
    await push(USER_ID, 'entry-1')

    // #when
    const saved = save({ cursor: EMPTY_LOG })

    // #then
    await expect(saved).rejects.toThrow(LogMovedError)
    expect(await rowsOf('ai_usage')).toEqual([EARLIER_USAGE])
  })

  it('stops on an entry that shares the time of the cursor', async () => {
    // #given
    await db.batch(
      appendToLog(db, USER_ID, [logEntry('entry-1'), logEntry('entry-2')], NOW.toISOString()),
    )
    const cursor = (await cursorOf(USER_ID)).replace('entry-2', 'entry-1')

    // #then
    await expect(save({ cursor })).rejects.toThrow(LogMovedError)
  })

  it('saves when only another person pushed', async () => {
    // #given
    await push(USER_ID, 'entry-0')
    const cursor = await cursorOf(USER_ID)
    await push(OTHER_USER_ID, 'entry-1')

    // #when
    await save({ cursor, entries: [logEntry('entry-2')] })

    // #then
    expect(await changesOf('batch-1')).toHaveLength(1)
  })

  it('stops an undo when a device pushed after the cursor', async () => {
    // #given
    await save({ entries: [logEntry('entry-0')] })
    const cursor = await cursorOf(USER_ID)
    await push(USER_ID, 'entry-1')
    const before = await everythingSaved()

    // #when
    const undone = undo({ cursor, entries: [logEntry('entry-2')] })

    // #then
    await expect(undone).rejects.toThrow(LogMovedError)
    expect(await everythingSaved()).toEqual(before)
  })

  it("recognizes D1's own message", async () => {
    // #given
    const message =
      'D1_ERROR: NOT NULL constraint failed: ai_usage.changes: SQLITE_CONSTRAINT (extended: SQLITE_CONSTRAINT_NOTNULL)'
    const batch = () => Promise.reject(new Error(message))
    const failing = { ...db, batch } as unknown as D1Database

    // #when
    const saved = saveUndo(failing, {
      userId: USER_ID,
      cursor: EMPTY_LOG,
      entries: [],
      now: NOW,
      batch: 'batch-1',
      connectionId: null,
      undone: [],
      already_gone: [],
    })

    // #then
    await expect(saved).rejects.toThrow(LogMovedError)
  })
})

describe('savedToday', () => {
  it('counts only that person and that day', async () => {
    // #given
    await save({ entries: [logEntry('entry-1'), logEntry('entry-2')] })

    // #then
    const nothing = { changes: 0, entries: 0 }
    expect(await savedToday(db, USER_ID, NOW)).toEqual({ changes: 1, entries: 2 })
    expect(await savedToday(db, USER_ID, after(DAY))).toEqual(nothing)
    expect(await savedToday(db, OTHER_USER_ID, NOW)).toEqual(nothing)
  })
})

describe('saveUndo', () => {
  it('writes the entries and marks the changes, without counting them', async () => {
    // #given
    await save({ changes: [added('expense-1'), added('expense-2')] })
    const [first] = await changesOf('batch-1')

    // #when
    await undo({ entries: [logEntry('entry-1')], undone: [first.change_id], now: after(HOUR) })

    // #then
    expect((await rowsOf('sync_log')).map((row) => row.id)).toEqual(['entry-1'])
    expect((await changesOf('batch-1')).map((change) => change.undone)).toEqual([true, false])
    expect(await getBatch(db, USER_ID, 'batch-1', NOW)).toMatchObject({
      undone_at: after(HOUR).toISOString(),
      changes: 2,
      not_undone: 1,
      can_undo: true,
    })
    expect(await savedToday(db, USER_ID, NOW)).toEqual({ changes: 2, entries: 0 })
  })

  it('keeps the time of the first undo', async () => {
    // #given
    await save({ changes: [added('expense-1'), added('expense-2')] })
    const [first] = await changesOf('batch-1')
    await undo({ undone: [first.change_id], now: after(HOUR) })

    // #when
    await undo({ now: after(2 * HOUR) })

    // #then
    expect(await getBatch(db, USER_ID, 'batch-1', NOW)).toMatchObject({
      undone_at: after(HOUR).toISOString(),
      not_undone: 0,
    })
  })

  it('works on a day without any calls', async () => {
    // #given
    await save()

    // #when
    await undo({ now: after(3 * DAY) })

    // #then
    expect((await changesOf('batch-1')).map((change) => change.undone)).toEqual([true])
  })

  it('tells what was undone from what was already gone, and leaves nothing of either', async () => {
    // #given
    await save({ changes: ['a', 'b', 'c'].map(added) })
    const [first, second] = await idsOf('batch-1')

    // #when
    await undo({ undone: [first], already_gone: [second] })

    // #then
    expect((await rowsOf('ai_batch_changes')).map((row) => row.undone)).toEqual([1, 2, 0])
    expect((await changesOf('batch-1')).map((change) => change.undone)).toEqual([true, true, false])
    expect((await changesToUndo(db, USER_ID, 'batch-1')).map((change) => change.id)).toEqual(['c'])
    expect(await getBatch(db, USER_ID, 'batch-1', NOW)).toMatchObject({ changes: 3, not_undone: 1 })
  })

  it('keeps what an earlier undo wrote about a change', async () => {
    // #given
    await save({ changes: ['a', 'b'].map(added) })
    const [first, second] = await idsOf('batch-1')
    await undo({ undone: [first], already_gone: [second] })

    // #when
    await undo({ undone: [second], already_gone: [first] })

    // #then
    expect((await rowsOf('ai_batch_changes')).map((row) => row.undone)).toEqual([1, 2])
  })

  it.each([
    ['belongs to another person', OTHER_USER_ID, 'batch-1'],
    ['is unknown', USER_ID, 'unknown'],
  ])('saves nothing when the batch %s', async (_name, userId, batch) => {
    // #given
    await save()
    const ids = await idsOf('batch-1')
    const before = await everythingSaved()

    // #when
    const undone = undo({ userId, batch, undone: ids, entries: [logEntry('entry-1')] })

    // #then
    await expect(undone).rejects.toThrow('ai_batches.connection_id')
    expect(await everythingSaved()).toEqual(before)
  })

  it('leaves the changes of another batch alone', async () => {
    // #given
    await save({ id: 'batch-1' })
    await save({ id: 'batch-2' })
    const ids = (await changesOf('batch-2')).map((change) => change.change_id)

    // #when
    await undo({ batch: 'batch-1', undone: ids })

    // #then
    expect((await changesOf('batch-2')).map((change) => change.undone)).toEqual([false])
  })
})

describe('findOpenBatch', () => {
  const find = (
    where: Partial<Parameters<typeof findOpenBatch>[1]> = {},
  ): Promise<Amounts | null> =>
    findOpenBatch(db, {
      userId: USER_ID,
      connectionId: CONNECTION_ID,
      batch: 'batch-1',
      now: NOW,
      ...where,
    })

  beforeEach(() =>
    save({ entries: [logEntry('entry-1')], changes: [added('expense-1'), added('expense-2')] }),
  )

  it('counts the changes and entries of an open batch', async () => {
    expect(await find({ now: after(23 * HOUR) })).toEqual({ changes: 2, entries: 1 })
  })

  it('counts those of every save', async () => {
    // #given
    await save({ summary: null, entries: [logEntry('entry-2'), logEntry('entry-3')] })

    // #then
    expect(await find()).toEqual({ changes: 3, entries: 3 })
  })

  it('counts each receipt it waits for as a change, until the file arrives', async () => {
    // #given
    const at = NOW.toISOString()
    for (const [id, receivedAt] of [
      ['a', null],
      ['b', null],
      ['c', at],
    ]) {
      await db
        .prepare(
          `INSERT INTO ai_expected_receipts (
             id, user_id, batch_id, expense_key, file_name, created_at, received_at
           ) VALUES (?, ?, 'batch-1', 'expense-1', 'a.jpg', ?, ?)`,
        )
        .bind(id, USER_ID, at, receivedAt)
        .run()
    }

    // #then
    expect(await find()).toEqual({ changes: 4, entries: 1 })
  })

  it.each([
    ['another connection', { connectionId: 'connection-2' }],
    ['another person', { userId: OTHER_USER_ID }],
    ['an unknown batch', { batch: 'unknown' }],
    ['a batch older than 24 hours', { now: after(DAY + 1) }],
  ])('finds nothing for %s', async (_name, where) => {
    expect(await find(where)).toBeNull()
  })

  it('finds nothing after an undo', async () => {
    // #given
    await undo()

    // #then
    expect(await find()).toBeNull()
  })
})

describe('listBatches', () => {
  async function everyPage(limit: number): Promise<BatchView[]> {
    const batches: BatchView[] = []
    let cursor: string | undefined
    do {
      const page = await listBatches(db, USER_ID, { cursor, limit, now: NOW })
      expect(page.batches.length).toBeLessThanOrEqual(limit)
      batches.push(...page.batches)
      cursor = page.next_cursor ?? undefined
    } while (cursor)
    return batches
  }

  it('pages from the newest without repeating or skipping any that share a time', async () => {
    // #given
    await save({ id: 'batch-0', now: after(-HOUR) })
    for (const id of ['batch-3', 'batch-1', 'batch-4', 'batch-2']) await save({ id })
    await save({ id: 'batch-5', now: after(HOUR) })

    // #then
    expect((await everyPage(2)).map((batch) => batch.id)).toEqual([
      'batch-5',
      'batch-4',
      'batch-3',
      'batch-2',
      'batch-1',
      'batch-0',
    ])
  })

  it('counts what is left to undo', async () => {
    // #given
    await save({ changes: [added('expense-1'), added('expense-2'), added('expense-3')] })
    const [first] = await changesOf('batch-1')
    await undo({ undone: [first.change_id] })

    // #then
    const { batches } = await listBatches(db, USER_ID, { now: NOW })
    expect(batches).toMatchObject([{ changes: 3, not_undone: 2, can_undo: true }])
  })

  it('cannot undo when nothing is left', async () => {
    // #given
    await save()
    await undo()

    // #then
    const { batches } = await listBatches(db, USER_ID, { now: NOW })
    expect(batches).toMatchObject([{ not_undone: 0, can_undo: false }])
  })

  it.each([
    [UNDO_DAYS * DAY, true],
    [UNDO_DAYS * DAY + 1, false],
  ])('after %d ms, can undo: %s', async (ms, canUndo) => {
    // #given
    await save()

    // #then
    const { batches } = await listBatches(db, USER_ID, { now: after(ms) })
    expect(batches).toMatchObject([{ can_undo: canUndo }])
  })

  it("leaves out another person's batches", async () => {
    // #given
    await save()

    // #then
    expect(await listBatches(db, OTHER_USER_ID, { now: NOW })).toEqual({
      batches: [],
      next_cursor: null,
    })
  })

  it('gives 50 unless asked for another number', async () => {
    // #given
    for (let i = 0; i < 51; i++) await save({ id: `batch-${i}` })

    // #then
    const page = await listBatches(db, USER_ID, { now: NOW })
    expect(page.batches).toHaveLength(50)
    expect(page.next_cursor).not.toBeNull()
  })

  it.each([
    { cursor: 'batch-1' },
    { cursor: '2026-03-01' },
    { limit: 0 },
    { limit: 101 },
    { limit: 1.5 },
  ])('refuses %j', async (page) => {
    await expect(listBatches(db, USER_ID, { ...page, now: NOW })).rejects.toThrow(
      InvalidFilterError,
    )
  })
})

describe('getBatch', () => {
  it("gives nothing for another person's batch or an unknown one", async () => {
    // #given
    await save()

    // #then
    expect(await getBatch(db, OTHER_USER_ID, 'batch-1', NOW)).toBeNull()
    expect(await getBatch(db, USER_ID, 'unknown', NOW)).toBeNull()
  })
})

describe('listChanges', () => {
  it('pages from the newest change to the oldest', async () => {
    // #given
    await save({ changes: ['a', 'b', 'c'].map(added) })

    // #when
    const first = await listChanges(db, USER_ID, 'batch-1', { limit: 2 })
    const second = await listChanges(db, USER_ID, 'batch-1', {
      limit: 2,
      cursor: first.next_cursor!,
    })

    // #then
    expect(first.changes.map((change) => change.id)).toEqual(['c', 'b'])
    expect(second.changes.map((change) => change.id)).toEqual(['a'])
    expect(first.next_cursor).toBe(String(first.changes[1].change_id))
    expect(second.next_cursor).toBeNull()
  })

  it("gives nothing for another person's batch", async () => {
    // #given
    await save()

    // #then
    expect(await listChanges(db, OTHER_USER_ID, 'batch-1', {})).toEqual({
      changes: [],
      next_cursor: null,
    })
  })

  it.each([{ cursor: 'expense-1' }, { cursor: '-1' }, { limit: 0 }, { limit: 101 }])(
    'refuses %j',
    async (page) => {
      await expect(listChanges(db, USER_ID, 'batch-1', page)).rejects.toThrow(InvalidFilterError)
    },
  )
})

describe('changesToUndo', () => {
  it('gives what is left, from the last change', async () => {
    // #given
    await save({ changes: ['a', 'b', 'c'].map(added) })
    const second = (await changesOf('batch-1'))[1]
    await undo({ undone: [second.change_id] })

    // #then
    const left = await changesToUndo(db, USER_ID, 'batch-1')
    expect(left.map((change) => change.id)).toEqual(['c', 'a'])
  })

  it("gives nothing for another person's batch", async () => {
    // #given
    await save()

    // #then
    expect(await changesToUndo(db, OTHER_USER_ID, 'batch-1')).toEqual([])
  })
})

describe('addedInBatch', () => {
  it('holds the expenses the batch added, also when it changed them later', async () => {
    // #given
    const category: Change = {
      table: 'categories',
      id: 'category-1',
      before: null,
      after: { name: 'Cafes', color: '#38bdf8', route: 'personal' },
    }
    await save({
      changes: [added('expense-1'), edited('expense-1'), edited('expense-2'), category],
    })
    await save({ id: 'batch-2', changes: [added('expense-3')] })

    // #then
    expect(await addedInBatch(db, USER_ID, 'batch-1')).toEqual(new Set(['expense-1']))
  })

  it('holds nothing of another person’s batch', async () => {
    // #given
    await save()

    // #then
    expect(await addedInBatch(db, OTHER_USER_ID, 'batch-1')).toEqual(new Set())
  })
})

describe('earlierAdditions', () => {
  const earlier = (ids: string[], userId = USER_ID): Promise<Map<string, EarlierAddition>> =>
    earlierAdditions(db, userId, ids)

  it('says when an addition was undone, and nothing about an unknown expense', async () => {
    // #given
    await save()
    await undo()

    // #then
    expect(await earlier(['expense-1', 'unknown'])).toEqual(new Map([['expense-1', 'undone']]))
  })

  it('goes by the newest addition', async () => {
    // #given
    await save({ id: 'batch-1' })
    await undo({ batch: 'batch-1' })
    await save({ id: 'batch-2' })

    // #then
    expect(await earlier(['expense-1'])).toEqual(new Map([['expense-1', 'not_undone']]))
  })

  it('says when an expense was added, changed and then undone', async () => {
    // #given
    await save({ changes: [added('expense-1'), edited('expense-1')] })
    await undo()

    // #then
    expect(await earlier(['expense-1'])).toEqual(new Map([['expense-1', 'undone']]))
  })

  it('doesn’t count an addition as undone when the expense was already gone', async () => {
    // #given
    await save()
    await undo({ already_gone: await idsOf('batch-1') })

    // #then
    expect(await earlier(['expense-1'])).toEqual(new Map([['expense-1', 'not_undone']]))
  })

  it('doesn’t go by an older addition that was undone', async () => {
    // #given
    await save({ id: 'batch-1' })
    await undo({ batch: 'batch-1' })
    await save({ id: 'batch-2' })
    await undo({ batch: 'batch-2', already_gone: await idsOf('batch-2') })

    // #then
    expect(await earlier(['expense-1'])).toEqual(new Map([['expense-1', 'not_undone']]))
  })

  it('doesn’t count an addition as undone after a later change that is in place', async () => {
    // #given
    await save({ id: 'batch-1' })
    await undo({ batch: 'batch-1' })
    await save({ id: 'batch-2', changes: [deleted('expense-1')] })

    // #then
    expect(await earlier(['expense-1'])).toEqual(new Map([['expense-1', 'not_undone']]))
  })

  it('says when an addition is still there', async () => {
    // #given
    await save()

    // #then
    expect(await earlier(['expense-1'])).toEqual(new Map([['expense-1', 'not_undone']]))
  })

  it.each([
    ['in place', false],
    ['undone', true],
  ])('says nothing about an expense with only a deletion, %s', async (_name, isUndone) => {
    // #given
    await save({ changes: [deleted('expense-1')] })
    if (isUndone) await undo()

    // #then
    expect(await earlier(['expense-1'])).toEqual(new Map())
  })

  it("ignores another person's changes", async () => {
    // #given
    await save()
    await undo()

    // #then
    expect(await earlier(['expense-1'], OTHER_USER_ID)).toEqual(new Map())
  })

  it('takes 100 ids', async () => {
    // #given
    const ids = Array.from({ length: 100 }, (_, index) => `expense-${index}`)
    await save({ changes: ids.map(added) })
    await undo()

    // #then
    expect((await earlier(ids)).size).toBe(100)
  })
})

describe('lastChangesInOtherBatches', () => {
  const lastChanges = (batch = 'batch-1', userId = USER_ID): Promise<Map<string, number>> =>
    lastChangesInOtherBatches(db, userId, batch)

  it('gives the newest change in place to each expense of the batch', async () => {
    // #given
    await save({ changes: ['a', 'b'].map(added) })
    await save({ id: 'batch-2', changes: [edited('a'), edited('other')] })
    await save({ id: 'batch-3', changes: [deleted('a')] })

    // #then
    const [newest] = await idsOf('batch-3')
    expect(await lastChanges()).toEqual(new Map([['a', newest]]))
  })

  it.each([
    ['undone', []],
    ['already gone', ['batch-2']],
  ])('leaves out a change that was %s', async (_name, gone) => {
    // #given
    await save({ changes: [added('a')] })
    await save({ id: 'batch-2', changes: [edited('a')] })
    await undo({ batch: 'batch-2', already_gone: gone.length > 0 ? await idsOf('batch-2') : [] })

    // #then
    expect(await lastChanges()).toEqual(new Map())
  })

  it('ignores another person’s changes', async () => {
    // #given
    await save({ changes: [added('a')] })
    await save({
      id: 'batch-2',
      userId: OTHER_USER_ID,
      connectionId: 'connection-2',
      changes: [edited('a')],
    })

    // #then
    expect(await lastChanges()).toEqual(new Map())
    expect(await lastChanges('batch-1', OTHER_USER_ID)).toEqual(new Map())
  })
})

describe('lastChangesInOtherBatches of a receipt', () => {
  it('gives the newest change in place, apart from an expense with the same ID', async () => {
    // #given
    await save({ changes: [linked('a'), linked('b')] })
    await save({ id: 'batch-2', changes: [linked('a'), edited('b')] })

    // #then
    const [ofA] = await idsOf('batch-2')
    expect(await lastChangesInOtherBatches(db, USER_ID, 'batch-1')).toEqual(new Map([['a', ofA]]))
  })
})

describe('receiptsRemovedInOtherBatches', () => {
  const removals = (batch = 'batch-1', userId = USER_ID): Promise<Map<string, number>> =>
    receiptsRemovedInOtherBatches(db, userId, batch)
  const deletedWith = (...receipts: string[]): Change => ({
    table: 'expenses',
    id: 'expense-1',
    before: snapshot({ receipts }),
    after: null,
  })

  it('gives the newest removal in place of each receipt that went with an expense', async () => {
    // #given
    await save({ changes: [deletedWith('a', 'b', 'c')] })
    await save({ id: 'batch-2', changes: [removed('a'), linked('b'), removed('other')] })
    await save({ id: 'batch-3', changes: [removed('a')] })
    await save({ id: 'batch-4', changes: [removed('c')] })
    await undo({ batch: 'batch-4', already_gone: await idsOf('batch-4') })

    // #then
    const [newest] = await idsOf('batch-3')
    expect(await removals()).toEqual(new Map([['a', newest]]))
  })

  it('gives the newest deletion that took a receipt this batch removed itself', async () => {
    // #given
    await save({ changes: [removed('a'), removed('b')] })
    await save({ id: 'batch-2', changes: [deletedWith('a')] })

    // #then
    const [ofExpense] = await idsOf('batch-2')
    expect(await removals()).toEqual(new Map([['a', ofExpense]]))
  })

  it('ignores another person’s changes', async () => {
    // #given
    await save({ changes: [deletedWith('a')] })
    await save({
      id: 'batch-2',
      userId: OTHER_USER_ID,
      connectionId: 'connection-2',
      changes: [removed('a')],
    })

    // #then
    expect(await removals()).toEqual(new Map())
    expect(await removals('batch-1', OTHER_USER_ID)).toEqual(new Map())
  })
})

describe('restorableDeletions', () => {
  const restorable = (exceptBatch = 'another', now = NOW, userId = USER_ID): Promise<Set<string>> =>
    restorableDeletions(db, userId, ['a', 'b', 'unknown'], { exceptBatch, now })

  it('holds only the expenses with a deletion in place', async () => {
    // #given
    await save({ changes: [deleted('a'), added('b'), deleted('not-asked')] })

    // #then
    expect(await restorable()).toEqual(new Set(['a']))
  })

  it('leaves out one whose deletion was undone', async () => {
    // #given
    await save({ changes: [deleted('a'), deleted('b')] })
    const [first] = await idsOf('batch-1')
    await undo({ undone: [first] })

    // #then
    expect(await restorable()).toEqual(new Set(['b']))
  })

  it('leaves out the given batch, another person’s and ones too old to undo', async () => {
    // #given
    await save({ changes: [deleted('a')] })

    // #then
    expect(await restorable('batch-1')).toEqual(new Set())
    expect(await restorable('another', NOW, OTHER_USER_ID)).toEqual(new Set())
    expect(await restorable('another', after(UNDO_DAYS * DAY))).toEqual(new Set(['a']))
    expect(await restorable('another', after(UNDO_DAYS * DAY + 1))).toEqual(new Set())
  })
})

describe('looking up earlier changes of some expenses', () => {
  it.each<[string, (on: D1Database) => Promise<unknown>]>([
    ['earlierAdditions', (on) => earlierAdditions(on, USER_ID, ['a'])],
    ['lastChangesInOtherBatches', (on) => lastChangesInOtherBatches(on, USER_ID, 'batch-1')],
    [
      'receiptsRemovedInOtherBatches',
      (on) => receiptsRemovedInOtherBatches(on, USER_ID, 'batch-1'),
    ],
    [
      'restorableDeletions',
      (on) => restorableDeletions(on, USER_ID, ['a'], { exceptBatch: 'batch-1', now: NOW }),
    ],
  ])(
    '%s finds the changes by expense, not through all of the person’s batches',
    async (_, find) => {
      // #given
      const steps: string[] = []
      const explaining = {
        prepare: (sql: string) => ({
          bind: (...values: unknown[]) => ({
            all: async () => {
              const plan = db.prepare(`EXPLAIN QUERY PLAN ${sql}`).bind(...values)
              steps.push(...(await plan.all<{ detail: string }>()).results.map((row) => row.detail))
              return db
                .prepare(sql)
                .bind(...values)
                .all()
            },
          }),
        }),
      } as unknown as D1Database

      // #when
      await find(explaining)

      // #then
      expect(steps).toContain('SEARCH c USING INDEX idx_ai_batch_changes_record (record_id=?)')
      expect(steps.join()).not.toContain('user_id=?')
    },
  )
})

describe('eraseOldBatches', () => {
  it('erases batches older than 90 days with their changes, and nothing newer', async () => {
    // #given
    for (let i = 0; i < 45; i++) {
      await save({ id: `old-${i}`, changes: ['a', 'b'].map(added), now: after(-1) })
    }
    await save({ id: 'recent' })

    // #when
    await eraseOldBatches(db, after(UNDO_DAYS * DAY))

    // #then
    expect((await rowsOf('ai_batches')).map((row) => row.id)).toEqual(['recent'])
    expect((await rowsOf('ai_batch_changes')).map((row) => row.batch_id)).toEqual(['recent'])
  })

  it('does nothing when there is nothing to erase', async () => {
    // #given
    await save()

    // #when
    await eraseOldBatches(db, NOW)

    // #then
    expect(await rowsOf('ai_batches')).toHaveLength(1)
  })
})
