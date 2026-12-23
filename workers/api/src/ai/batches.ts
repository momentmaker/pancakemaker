import { appendToLog, decodeCursor, type LogEntry } from '../lib/sync-log.js'
import { day } from './connections.js'
import { cursorValue, limitValue, TIME_CURSOR } from './reads.js'
import type { Change } from './snapshots.js'

export const MAX_BATCH_CHANGES = 1000
export const UNDO_DAYS = 90

const HOUR_MS = 60 * 60 * 1000
const OPEN_MS = 24 * HOUR_MS
const UNDO_MS = UNDO_DAYS * 24 * HOUR_MS
// Each can hold up to MAX_BATCH_CHANGES changes, and one statement deletes them all.
const ERASED_AT_ONCE = 20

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

const timeBefore = (now: Date, ms: number): string => new Date(now.getTime() - ms).toISOString()

export async function findOpenBatch(
  db: D1Database,
  where: { userId: string; connectionId: string; batch: string; now: Date },
): Promise<{ changes: number } | null> {
  return db
    .prepare(
      `SELECT (SELECT COUNT(*) FROM ai_batch_changes WHERE batch_id = b.id) AS changes
       FROM ai_batches b
       WHERE b.id = ? AND b.user_id = ? AND b.connection_id = ?
         AND b.undone_at IS NULL AND b.created_at >= ?`,
    )
    .bind(where.batch, where.userId, where.connectionId, timeBefore(where.now, OPEN_MS))
    .first<{ changes: number }>()
}

export async function changesToday(db: D1Database, userId: string, now: Date): Promise<number> {
  const row = await db
    .prepare('SELECT changes FROM ai_usage WHERE user_id = ? AND day = ?')
    .bind(userId, day(now))
    .first<{ changes: number }>()
  return row?.changes ?? 0
}

// A null count breaks the column's NOT NULL rule, which stops the whole batch.
function countUnlessLogMoved(db: D1Database, saving: Saving, changes: number): D1PreparedStatement {
  const { timestamp, id } = decodeCursor(saving.cursor)
  return db
    .prepare(
      `INSERT INTO ai_usage (user_id, day, calls, changes)
       SELECT ?, ?, 0, CASE WHEN EXISTS (
         SELECT 1 FROM sync_log
         WHERE user_id = ? AND server_timestamp >= ? AND (server_timestamp > ? OR id > ?)
       ) THEN NULL ELSE ? END WHERE true
       ON CONFLICT(user_id, day) DO UPDATE SET changes = changes + excluded.changes`,
    )
    .bind(saving.userId, day(saving.now), saving.userId, timestamp, timestamp, id, changes)
}

const isLogMoved = (error: unknown): boolean =>
  error instanceof Error && error.message.includes('NOT NULL constraint failed: ai_usage.changes')

async function save(
  db: D1Database,
  saving: Saving,
  changes: number,
  statements: D1PreparedStatement[],
): Promise<void> {
  try {
    await db.batch([
      countUnlessLogMoved(db, saving, changes),
      ...statements,
      ...appendToLog(db, saving.userId, saving.entries, saving.now.toISOString()),
    ])
  } catch (error) {
    if (isLogMoved(error)) throw new LogMovedError()
    throw error
  }
}

// Without a connection of this person, client_name is null and the whole save fails.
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

// Without a batch of this person and connection that can still grow, batch_id is null and the
// whole save fails.
function insertChanges(
  db: D1Database,
  userId: string,
  batch: { id: string; connectionId: string },
  changes: Change[],
): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO ai_batch_changes (batch_id, table_name, record_id, before, after)
       SELECT (SELECT id FROM ai_batches
               WHERE id = ? AND user_id = ? AND connection_id = ? AND undone_at IS NULL),
              json_extract(value, '$.table'), json_extract(value, '$.id'),
              json_extract(value, '$.before'), json_extract(value, '$.after')
       FROM json_each(?) ORDER BY key`,
    )
    .bind(batch.id, userId, batch.connectionId, JSON.stringify(changes))
}

export async function saveChanges(
  db: D1Database,
  saving: Saving & {
    batch: { id: string; connectionId: string; summary: string | null } // null continues it
    changes: Change[]
  },
): Promise<void> {
  const { batch, changes, userId } = saving
  const { summary } = batch
  const statements = summary === null ? [] : [insertBatch(db, saving, { ...batch, summary })]
  statements.push(insertChanges(db, userId, batch, changes))
  await save(db, saving, changes.length, statements)
}

export async function saveUndo(
  db: D1Database,
  saving: Saving & { batch: string; undone: number[] },
): Promise<void> {
  const { batch, undone, userId } = saving
  await save(db, saving, 0, [
    db
      .prepare(
        `UPDATE ai_batch_changes SET undone = 1
         WHERE batch_id = (SELECT id FROM ai_batches WHERE id = ? AND user_id = ?)
           AND id IN (SELECT value FROM json_each(?))`,
      )
      .bind(batch, userId, JSON.stringify(undone)),
    db
      .prepare(
        'UPDATE ai_batches SET undone_at = ? WHERE id = ? AND user_id = ? AND undone_at IS NULL',
      )
      .bind(saving.now.toISOString(), batch, userId),
  ])
}

type BatchRow = Omit<BatchView, 'can_undo'>

const BATCH_COLUMNS = `b.id, b.client_name AS app, b.summary, b.created_at, b.undone_at,
  (SELECT COUNT(*) FROM ai_batch_changes WHERE batch_id = b.id) AS changes,
  (SELECT COUNT(*) FROM ai_batch_changes WHERE batch_id = b.id AND undone = 0) AS not_undone`

const batchView = (row: BatchRow, now: Date): BatchView => ({
  ...row,
  can_undo: row.not_undone > 0 && row.created_at >= timeBefore(now, UNDO_MS),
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
      `SELECT ${BATCH_COLUMNS} FROM ai_batches b
       WHERE b.user_id = ? ${cursor ? 'AND (b.created_at, b.id) < (?, ?)' : ''}
       ORDER BY b.created_at DESC, b.id DESC
       LIMIT ?`,
    )
    .bind(userId, ...(cursor ?? []), limit + 1)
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
    .prepare(`SELECT ${BATCH_COLUMNS} FROM ai_batches b WHERE b.id = ? AND b.user_id = ?`)
    .bind(id, userId)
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
    undone: row.undone === 1,
  }) as StoredChange

export async function listChanges(
  db: D1Database,
  userId: string,
  batch: string,
  page: { cursor?: string; limit?: number },
): Promise<{ changes: StoredChange[]; next_cursor: string | null }> {
  const limit = limitValue(page.limit)
  const [after] = cursorValue(page.cursor, CHANGE_CURSOR) ?? ['0']
  const { results } = await db
    .prepare(`${CHANGES_OF_BATCH} AND c.id > ? ORDER BY c.id LIMIT ?`)
    .bind(batch, userId, Number(after), limit + 1)
    .all<ChangeRow>()
  const rows = results.slice(0, limit)
  const last = rows.at(-1)
  return {
    changes: rows.map(storedChange),
    next_cursor: results.length > limit && last ? String(last.change_id) : null,
  }
}

/** What is left of a batch, in the order to undo it. */
export async function changesToUndo(
  db: D1Database,
  userId: string,
  batch: string,
): Promise<StoredChange[]> {
  const { results } = await db
    .prepare(`${CHANGES_OF_BATCH} AND c.undone = 0 ORDER BY c.id DESC`)
    .bind(batch, userId)
    .all<ChangeRow>()
  return results.map(storedChange)
}

export async function addedInBatch(
  db: D1Database,
  userId: string,
  batch: string,
): Promise<Set<string>> {
  const { results } = await db
    .prepare(
      `SELECT c.record_id AS id
       FROM ai_batch_changes c JOIN ai_batches b ON b.id = c.batch_id
       WHERE b.id = ? AND b.user_id = ? AND c.table_name = 'expenses' AND c.before IS NULL`,
    )
    .bind(batch, userId)
    .all<{ id: string }>()
  return new Set(results.map((row) => row.id))
}

/** The expenses an undo took away: added, and with no change since then still in place. */
export async function removedByUndo(
  db: D1Database,
  userId: string,
  ids: string[],
): Promise<Set<string>> {
  const { results } = await db
    .prepare(
      `SELECT c.record_id AS id
       FROM ai_batch_changes c JOIN ai_batches b ON b.id = c.batch_id
       WHERE b.user_id = ? AND c.table_name = 'expenses'
         AND c.record_id IN (SELECT value FROM json_each(?))
       GROUP BY c.record_id
       HAVING MAX(CASE WHEN c.before IS NULL AND c.undone = 1 THEN c.id END)
            > MAX(CASE WHEN c.undone = 0 THEN c.id ELSE 0 END)`,
    )
    .bind(userId, JSON.stringify(ids))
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
