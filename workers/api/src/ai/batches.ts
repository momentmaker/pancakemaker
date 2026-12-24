import { appendToLog, decodeCursor, type LogEntry } from '../lib/sync-log.js'
import { day, idleCutoff, IS_LIVE } from './connections.js'
import { EditingEndedError } from './errors.js'
import {
  eraseReplaced,
  eraseWaiting,
  eraseWaitingFor,
  expectedCutoff,
  markReceived,
  putExpected,
  waitingCount,
  type ExpectedReceipt,
} from './expected-receipts.js'
import { OPEN_BATCH_ID, openBatchValues, type OpenBatch } from './open-batch.js'
import { cursorValue, limitValue, TIME_CURSOR } from './reads.js'
import { changeKey, type Change } from './snapshots.js'

export const MAX_BATCH_CHANGES = 1000
// So that an undo fits in one write, however many tags the changes have.
export const MAX_BATCH_ENTRIES = 5000
export const UNDO_DAYS = 90

const HOUR_MS = 60 * 60 * 1000
export const OWN_BATCH_HOURS = 24
const OWN_MS = OWN_BATCH_HOURS * HOUR_MS
const UNDO_MS = UNDO_DAYS * 24 * HOUR_MS
// Each can hold up to MAX_BATCH_CHANGES changes, and one statement deletes them all.
const ERASED_AT_ONCE = 20

// D1 takes at most 2 MB for one value.
const MAX_VALUE_BYTES = 1_000_000

const CHANGE_CURSOR = /^(\d{1,15})$/

export type StoredChange = Change & { change_id: number; undone: boolean }

export interface BatchView {
  id: string
  app: string
  summary: string
  created_at: string
  undone_at: string | null
  changes: number
  not_undone: number
  waiting_receipts: number // files that were asked for and can still arrive
  can_undo: boolean
}

// Thrown when a device pushed after the change was worked out. Nothing was saved.
export class LogMovedError extends Error {
  constructor() {
    super('The log has grown since this change was worked out')
    this.name = 'LogMovedError'
  }
}

export interface Saving {
  userId: string
  cursor: string // the copy's position when the change was worked out
  entries: LogEntry[]
  now: Date
}

/** What a batch or a day holds, or what a save adds to it. */
export interface Amounts {
  changes: number
  entries: number // in the log
}

const timeBefore = (now: Date, ms: number): string => new Date(now.getTime() - ms).toISOString()

export interface OwnBatch {
  userId: string
  connectionId: string
  batch: string
  now: Date
}

// An AI can add to a batch and undo it for this long, and only with the connection that started it.
const IS_OWN_RECENT = 'b.user_id = ? AND b.connection_id = ? AND b.created_at >= ?'

const ownRecentValues = ({ userId, connectionId, now }: Omit<OwnBatch, 'batch'>): string[] => [
  userId,
  connectionId,
  timeBefore(now, OWN_MS),
]

/** With each receipt it waits for as a change, because its file adds one without being refused. */
export async function findOpenBatch(db: D1Database, where: OwnBatch): Promise<Amounts | null> {
  return db
    .prepare(
      `SELECT (SELECT COUNT(*) FROM ai_batch_changes WHERE batch_id = b.id)
                + ${waitingCount()} AS changes, b.entries
       FROM ai_batches b WHERE b.id = ? AND ${IS_OWN_RECENT} AND b.undone_at IS NULL`,
    )
    .bind(where.batch, ...ownRecentValues(where))
    .first<Amounts>()
}

/** Whether this connection started the batch in the last 24 hours, undone or not. */
export async function isOwnRecentBatch(db: D1Database, where: OwnBatch): Promise<boolean> {
  const row = await db
    .prepare(`SELECT 1 FROM ai_batches b WHERE b.id = ? AND ${IS_OWN_RECENT}`)
    .bind(where.batch, ...ownRecentValues(where))
    .first()
  return row !== null
}

/** The batches this connection started in the last 24 hours, undone or not. */
export async function ownRecentBatches(
  db: D1Database,
  where: Omit<OwnBatch, 'batch'>,
): Promise<Set<string>> {
  const { results } = await db
    .prepare(`SELECT b.id FROM ai_batches b WHERE ${IS_OWN_RECENT}`)
    .bind(...ownRecentValues(where))
    .all<{ id: string }>()
  return new Set(results.map(({ id }) => id))
}

/** What the AIs of a person saved today. */
export async function savedToday(db: D1Database, userId: string, now: Date): Promise<Amounts> {
  const row = await db
    .prepare('SELECT changes, entries FROM ai_usage WHERE user_id = ? AND day = ?')
    .bind(userId, day(now))
    .first<Amounts>()
  return row ?? { changes: 0, entries: 0 }
}

// A null count breaks the column's NOT NULL rule, which stops the whole batch.
function countUnlessLogMoved(
  db: D1Database,
  saving: Saving,
  { changes, entries }: Amounts,
): D1PreparedStatement {
  const { timestamp, id } = decodeCursor(saving.cursor)
  return db
    .prepare(
      `INSERT INTO ai_usage (user_id, day, calls, entries, changes)
       SELECT ?, ?, 0, ?, CASE WHEN EXISTS (
         SELECT 1 FROM sync_log
         WHERE user_id = ? AND server_timestamp >= ? AND (server_timestamp > ? OR id > ?)
       ) THEN NULL ELSE ? END WHERE true
       ON CONFLICT(user_id, day) DO UPDATE SET
         changes = changes + excluded.changes, entries = entries + excluded.entries`,
    )
    .bind(saving.userId, day(saving.now), entries, saving.userId, timestamp, timestamp, id, changes)
}

const isLogMoved = (error: unknown): boolean =>
  error instanceof Error && error.message.includes('NOT NULL constraint failed: ai_usage.changes')

// Without a connection of this person that may edit now, client_name is null and nothing is saved.
function requireEditor(
  db: D1Database,
  { userId, now }: Saving,
  connectionId: string,
): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO ai_batches (id, user_id, connection_id, client_name, summary, created_at)
       SELECT NULL, ?, ?, NULL, '', '' WHERE NOT EXISTS (
         SELECT 1 FROM ai_connections
         WHERE id = ? AND user_id = ? AND access = 'edit' AND ${IS_LIVE}
       )`,
    )
    .bind(userId, connectionId, connectionId, userId, idleCutoff(now))
}

const isEditorGone = (error: unknown): boolean =>
  error instanceof Error &&
  error.message.includes('NOT NULL constraint failed: ai_batches.client_name')

async function save(
  db: D1Database,
  saving: Saving,
  counted: Amounts,
  statements: D1PreparedStatement[],
): Promise<void> {
  try {
    await db.batch([
      countUnlessLogMoved(db, saving, counted),
      ...statements,
      ...appendToLog(db, saving.userId, saving.entries, saving.now.toISOString()),
    ])
  } catch (error) {
    if (isLogMoved(error)) throw new LogMovedError()
    if (isEditorGone(error)) throw new EditingEndedError()
    throw error
  }
}

function insertBatch(
  db: D1Database,
  saving: Saving,
  batch: { id: string; connectionId: string; summary: string },
): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO ai_batches (id, user_id, connection_id, client_name, summary, created_at)
       VALUES (?, ?, ?, (SELECT client_name FROM ai_connections WHERE id = ? AND user_id = ?), ?, ?)`,
    )
    .bind(
      batch.id,
      saving.userId,
      batch.connectionId,
      batch.connectionId,
      saving.userId,
      batch.summary,
      saving.now.toISOString(),
    )
}

function jsonParts(changes: Change[]): string[] {
  const parts: string[][] = []
  const encoder = new TextEncoder()
  let bytes = MAX_VALUE_BYTES
  for (const change of changes) {
    const json = JSON.stringify(change)
    const added = encoder.encode(json).length + 1
    if (bytes + added >= MAX_VALUE_BYTES) {
      parts.push([])
      bytes = 1
    }
    parts.at(-1)!.push(json)
    bytes += added
  }
  return parts.map((part) => `[${part.join(',')}]`)
}

function insertChanges(db: D1Database, batch: OpenBatch, changes: Change[]): D1PreparedStatement[] {
  const insert = db.prepare(
    `INSERT INTO ai_batch_changes (batch_id, table_name, record_id, before, after)
     SELECT ${OPEN_BATCH_ID},
            json_extract(value, '$.table'), json_extract(value, '$.id'),
            json_extract(value, '$.before'), json_extract(value, '$.after')
     FROM json_each(?) ORDER BY key`,
  )
  return jsonParts(changes).map((part) => insert.bind(...openBatchValues(batch), part))
}

interface SavingInBatch extends Saving {
  batch: { id: string; connectionId: string; summary: string | null } // null continues it
}

async function saveInBatch(
  db: D1Database,
  saving: SavingInBatch,
  counted: { batchEntries: number; today: Amounts },
  statementsFor: (batch: OpenBatch) => D1PreparedStatement[],
): Promise<void> {
  const { batch, userId } = saving
  const { id, connectionId, summary } = batch
  const statements = [requireEditor(db, saving, connectionId)]
  if (summary !== null) statements.push(insertBatch(db, saving, { ...batch, summary }))
  statements.push(
    ...statementsFor({ id, userId, connectionId }),
    db
      .prepare('UPDATE ai_batches SET entries = entries + ? WHERE id = ? AND user_id = ?')
      .bind(counted.batchEntries, id, userId),
  )
  await save(db, saving, counted.today, statements)
}

// A receipt that is only corrected was there before, next to the file its expense waits for.
function newlyLinked(changes: Change[]): string[] {
  return changes.flatMap((change) => {
    if (change.table !== 'receipts') return []
    const key = change.after?.expense_key ?? null
    return key === null || key === change.before?.expense_key ? [] : [key]
  })
}

export async function saveChanges(
  db: D1Database,
  saving: SavingInBatch & { changes: Change[] },
): Promise<void> {
  const { changes, entries, userId, now } = saving
  const expenseKeys = newlyLinked(changes)
  const today = { changes: changes.length, entries: entries.length }
  await saveInBatch(db, saving, { batchEntries: entries.length, today }, (batch) => [
    ...insertChanges(db, batch, changes),
    ...(expenseKeys.length > 0 ? eraseWaitingFor(db, { userId, expenseKeys, now }) : []),
  ])
}

/** Each receipt counts as the change and the log entry that its file will add. */
export async function saveExpected(
  db: D1Database,
  saving: Omit<SavingInBatch, 'entries'> & {
    receipts: ExpectedReceipt[]
    replaced: string[]
    addedToBatch: number
    addedToday: number // without those that moved from another batch
  },
): Promise<void> {
  const { userId, receipts, replaced, addedToBatch, addedToday, now } = saving
  const counted = {
    batchEntries: addedToBatch,
    today: { changes: addedToday, entries: addedToday },
  }
  await saveInBatch(db, { ...saving, entries: [] }, counted, (batch) => [
    ...eraseReplaced(db, { userId, ids: replaced, now }),
    putExpected(db, batch, receipts, now),
  ])
}

const NOT_COUNTED: Amounts = { changes: 0, entries: 0 }

/** Counts nothing, because the file was counted when it was asked for. */
export async function saveReceived(
  db: D1Database,
  saving: Saving & {
    batch: OpenBatch
    connectionId: string | null // the one that sends the file, or null for the person
    change: Change
  },
): Promise<void> {
  const { batch, connectionId, change, userId, now } = saving
  await save(db, saving, NOT_COUNTED, [
    ...(connectionId === null ? [] : [requireEditor(db, saving, connectionId)]),
    ...insertChanges(db, batch, [change]),
    markReceived(db, { userId, id: change.id, now }),
  ])
}

// Without this batch of this person, connection_id is null and the whole undo fails.
function requireBatch(db: D1Database, userId: string, batch: string): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO ai_batches (id, user_id, connection_id, client_name, summary, created_at)
       SELECT NULL, ?, NULL, '', '', '' WHERE NOT EXISTS (
         SELECT 1 FROM ai_batches WHERE id = ? AND user_id = ?
       )`,
    )
    .bind(userId, batch, userId)
}

export async function saveUndo(
  db: D1Database,
  saving: Saving & {
    batch: string
    connectionId: string | null // null for the person
    undone: number[]
    already_gone: number[] // nothing was left to put back
  },
): Promise<void> {
  const { batch, connectionId, undone, already_gone, userId } = saving
  const mark = (value: 1 | 2, ids: number[]): D1PreparedStatement =>
    db
      .prepare(
        `UPDATE ai_batch_changes SET undone = ?
         WHERE batch_id = ? AND undone = 0 AND id IN (SELECT value FROM json_each(?))`,
      )
      .bind(value, batch, JSON.stringify(ids))
  await save(db, saving, NOT_COUNTED, [
    ...(connectionId === null ? [] : [requireEditor(db, saving, connectionId)]),
    requireBatch(db, userId, batch),
    mark(1, undone),
    mark(2, already_gone),
    ...eraseWaiting(db, { userId, batch, now: saving.now }),
    db
      .prepare('UPDATE ai_batches SET undone_at = ? WHERE id = ? AND undone_at IS NULL')
      .bind(saving.now.toISOString(), batch),
  ])
}

type BatchRow = Omit<BatchView, 'can_undo'>

// Its first value is the time from expectedCutoff.
const withCounts = (batches: string): string =>
  `SELECT b.id, b.client_name AS app, b.summary, b.created_at, b.undone_at,
          COUNT(c.id) AS changes, COALESCE(SUM(c.undone = 0), 0) AS not_undone,
          ${waitingCount('AND r.created_at >= ?')} AS waiting_receipts
   FROM (${batches}) b LEFT JOIN ai_batch_changes c ON c.batch_id = b.id
   GROUP BY b.id
   ORDER BY b.created_at DESC, b.id DESC`

const batchView = (row: BatchRow, now: Date): BatchView => ({
  ...row,
  can_undo:
    (row.not_undone > 0 || row.waiting_receipts > 0) && row.created_at >= timeBefore(now, UNDO_MS),
})

export async function listBatches(
  db: D1Database,
  userId: string,
  page: { cursor?: string; limit?: number; now: Date },
): Promise<{ batches: BatchView[]; next_cursor: string | null }> {
  const limit = limitValue(page.limit)
  const cursor = cursorValue(page.cursor, TIME_CURSOR)
  const { results } = await db
    .prepare(
      withCounts(
        `SELECT * FROM ai_batches
         WHERE user_id = ? ${cursor ? 'AND (created_at, id) < (?, ?)' : ''}
         ORDER BY created_at DESC, id DESC
         LIMIT ?`,
      ),
    )
    .bind(expectedCutoff(page.now), userId, ...(cursor ?? []), limit + 1)
    .all<BatchRow>()
  const rows = results.slice(0, limit)
  const last = rows.at(-1)
  return {
    batches: rows.map((row) => batchView(row, page.now)),
    next_cursor: results.length > limit && last ? `${last.created_at}|${last.id}` : null,
  }
}

export async function getBatch(
  db: D1Database,
  userId: string,
  id: string,
  now: Date,
): Promise<BatchView | null> {
  const row = await db
    .prepare(withCounts('SELECT * FROM ai_batches WHERE id = ? AND user_id = ?'))
    .bind(expectedCutoff(now), id, userId)
    .first<BatchRow>()
  return row ? batchView(row, now) : null
}

interface ChangeRow {
  change_id: number
  table: Change['table']
  id: string
  before: string | null
  after: string | null
  undone: number
}

const CHANGES_OF_BATCH = `SELECT c.id AS change_id, c.table_name AS "table", c.record_id AS id,
    c.before, c.after, c.undone
  FROM ai_batch_changes c JOIN ai_batches b ON b.id = c.batch_id
  WHERE b.id = ? AND b.user_id = ?`

const parseSnapshot = (stored: string | null): unknown =>
  stored === null ? null : JSON.parse(stored)

const storedChange = (row: ChangeRow): StoredChange =>
  ({
    ...row,
    before: parseSnapshot(row.before),
    after: parseSnapshot(row.after),
    undone: row.undone !== 0,
  }) as StoredChange

/** The changes of a batch, newest first. */
export async function listChanges(
  db: D1Database,
  userId: string,
  batch: string,
  page: { cursor?: string; limit?: number },
): Promise<{ changes: StoredChange[]; next_cursor: string | null }> {
  const limit = limitValue(page.limit)
  const cursor = cursorValue(page.cursor, CHANGE_CURSOR)
  const { results } = await db
    .prepare(`${CHANGES_OF_BATCH} ${cursor ? 'AND c.id < ?' : ''} ORDER BY c.id DESC LIMIT ?`)
    .bind(batch, userId, ...(cursor ?? []).map(Number), limit + 1)
    .all<ChangeRow>()
  const rows = results.slice(0, limit)
  const last = rows.at(-1)
  return {
    changes: rows.map(storedChange),
    next_cursor: results.length > limit && last ? String(last.change_id) : null,
  }
}

/**
 * What is left of a batch, in the order to undo it. Added categories go last, because deleting
 * one removes deleted expenses for good that another change of the batch still restores.
 */
export async function changesToUndo(
  db: D1Database,
  userId: string,
  batch: string,
): Promise<StoredChange[]> {
  const { results } = await db
    .prepare(
      `${CHANGES_OF_BATCH} AND c.undone = 0
       ORDER BY c.table_name = 'categories', c.id DESC`,
    )
    .bind(batch, userId)
    .all<ChangeRow>()
  return results.map(storedChange)
}

/** The expenses and receipts that a batch added. */
export async function addedInBatch(
  db: D1Database,
  userId: string,
  batch: string,
): Promise<Set<string>> {
  const { results } = await db
    .prepare(
      `SELECT c.record_id AS id
       FROM ai_batch_changes c JOIN ai_batches b ON b.id = c.batch_id
       WHERE b.id = ? AND b.user_id = ? AND c.table_name IN ('expenses', 'receipts')
         AND c.before IS NULL`,
    )
    .bind(batch, userId)
    .all<{ id: string }>()
  return new Set(results.map((row) => row.id))
}

// Each of these starts from the records. CROSS JOIN keeps SQLite from starting from the person's
// batches, which would read every change of the last 90 days.

export type EarlierAddition = 'undone' | 'not_undone'

/**
 * Whether the newest addition of each expense was undone, with no change since then still in
 * place. An expense that no AI added in the last 90 days is left out.
 */
export async function earlierAdditions(
  db: D1Database,
  userId: string,
  ids: string[],
): Promise<Map<string, EarlierAddition>> {
  const { results } = await db
    .prepare(
      `SELECT c.record_id AS id,
              MAX(CASE WHEN c.before IS NULL AND c.undone = 1 THEN c.id ELSE 0 END)
                > MAX(CASE WHEN c.undone = 1 THEN 0 ELSE c.id END) AS is_undone
       FROM json_each(?) wanted
       CROSS JOIN ai_batch_changes c ON c.record_id = wanted.value
       CROSS JOIN ai_batches b ON b.id = c.batch_id
       WHERE b.user_id = ? AND c.table_name = 'expenses'
       GROUP BY c.record_id
       HAVING MAX(c.before IS NULL)`,
    )
    .bind(JSON.stringify(ids), userId)
    .all<{ id: string; is_undone: number }>()
  return new Map(results.map((row) => [row.id, row.is_undone ? 'undone' : 'not_undone']))
}

/**
 * For each expense and receipt that a batch changed, the newest change that another batch made and
 * is still in place, by its changeKey.
 */
export async function lastChangesInOtherBatches(
  db: D1Database,
  userId: string,
  batch: string,
): Promise<Map<string, number>> {
  const { results } = await db
    .prepare(
      `SELECT c.record_id AS id, MAX(c.id) AS change_id,
              json_extract(c.after, '$.series') IS NOT NULL AS is_series
       FROM (SELECT DISTINCT changed.table_name, changed.record_id
             FROM ai_batches undoing CROSS JOIN ai_batch_changes changed
               ON changed.batch_id = undoing.id
             WHERE undoing.id = ? AND undoing.user_id = ?
               AND changed.table_name IN ('expenses', 'receipts')) own
       CROSS JOIN ai_batch_changes c
         ON c.record_id = own.record_id AND c.table_name = own.table_name
       CROSS JOIN ai_batches b ON b.id = c.batch_id
       WHERE b.user_id = ? AND b.id <> ? AND c.undone = 0
       GROUP BY c.record_id, is_series`,
    )
    .bind(batch, userId, userId, batch)
    .all<{ id: string; change_id: number; is_series: number }>()
  return new Map(
    results.map(({ id, change_id, is_series }) => [changeKey(id, is_series === 1), change_id]),
  )
}

/**
 * For each receipt that a batch removed, by itself or with its expense, the newest removal that
 * another batch made in either way and is still in place.
 */
export async function receiptsRemovedInOtherBatches(
  db: D1Database,
  userId: string,
  batch: string,
): Promise<Map<string, number>> {
  const { results } = await db
    .prepare(
      `WITH removals AS (
         SELECT changed.table_name, changed.record_id, changed.before
         FROM ai_batches undoing CROSS JOIN ai_batch_changes changed
           ON changed.batch_id = undoing.id
         WHERE undoing.id = ? AND undoing.user_id = ? AND changed.after IS NULL
       ), own AS (
         SELECT receipt.value AS id, removals.record_id AS expense_id
         FROM removals CROSS JOIN json_each(removals.before, '$.receipts') receipt
         WHERE removals.table_name = 'expenses'
         UNION
         SELECT record_id, json_extract(before, '$.expense_id')
         FROM removals WHERE table_name = 'receipts'
       )
       SELECT own.id, MAX(c.id) AS change_id
       FROM own
       CROSS JOIN ai_batch_changes c ON c.record_id IN (own.id, own.expense_id)
       CROSS JOIN ai_batches b ON b.id = c.batch_id
       WHERE b.user_id = ? AND b.id <> ? AND c.after IS NULL AND c.undone = 0
         AND CASE c.table_name
           WHEN 'receipts' THEN c.record_id = own.id
           WHEN 'expenses' THEN EXISTS (
             SELECT 1 FROM json_each(c.before, '$.receipts') receipt WHERE receipt.value = own.id
           )
         END
       GROUP BY own.id`,
    )
    .bind(batch, userId, userId, batch)
    .all<{ id: string; change_id: number }>()
  return new Map(results.map((row) => [row.id, row.change_id]))
}

/** The receipts that went with an expense whose deletion by this batch an earlier undo took back. */
export async function receiptsOfUndoneDeletions(
  db: D1Database,
  userId: string,
  batch: string,
): Promise<Set<string>> {
  const { results } = await db
    .prepare(
      `SELECT receipt.value AS id
       FROM ai_batches b CROSS JOIN ai_batch_changes c ON c.batch_id = b.id
       CROSS JOIN json_each(c.before, '$.receipts') receipt
       WHERE b.id = ? AND b.user_id = ? AND c.table_name = 'expenses' AND c.after IS NULL
         AND c.undone <> 0`,
    )
    .bind(batch, userId)
    .all<{ id: string }>()
  return new Set(results.map((row) => row.id))
}

/** Which of these deleted expenses undoing another batch can still restore. */
export async function restorableDeletions(
  db: D1Database,
  userId: string,
  ids: string[],
  { exceptBatch, now }: { exceptBatch: string; now: Date },
): Promise<Set<string>> {
  if (ids.length === 0) return new Set()
  const { results } = await db
    .prepare(
      `SELECT DISTINCT c.record_id AS id
       FROM json_each(?) wanted
       CROSS JOIN ai_batch_changes c ON c.record_id = wanted.value
       CROSS JOIN ai_batches b ON b.id = c.batch_id
       WHERE b.user_id = ? AND b.id <> ? AND b.created_at >= ?
         AND c.table_name = 'expenses' AND c.after IS NULL AND c.undone = 0`,
    )
    .bind(JSON.stringify(ids), userId, exceptBatch, timeBefore(now, UNDO_MS))
    .all<{ id: string }>()
  return new Set(results.map((row) => row.id))
}

export async function eraseOldBatches(db: D1Database, now: Date): Promise<void> {
  const cutoff = timeBefore(now, UNDO_MS)
  for (;;) {
    const { results } = await db
      .prepare('SELECT id FROM ai_batches WHERE created_at < ? ORDER BY created_at LIMIT ?')
      .bind(cutoff, ERASED_AT_ONCE)
      .all<{ id: string }>()
    if (results.length === 0) return
    const ids = JSON.stringify(results.map((batch) => batch.id))
    await db.batch(
      [
        'DELETE FROM ai_batch_changes WHERE batch_id IN (SELECT value FROM json_each(?))',
        'DELETE FROM ai_batches WHERE id IN (SELECT value FROM json_each(?))',
      ].map((sql) => db.prepare(sql).bind(ids)),
    )
  }
}
