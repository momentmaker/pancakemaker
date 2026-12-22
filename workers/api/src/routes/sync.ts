import { Hono } from 'hono'
import { MAX_PUSH_ENTRIES } from '@pancakemaker/shared'
import type { AppEnv } from '../types.js'
import { requireAuth } from '../middleware/auth.js'

interface SyncEntry {
  id: string
  table_name: string
  record_id: string
  action: 'create' | 'update' | 'delete'
  payload: string
  local_timestamp: string
}

const VALID_TABLES = new Set([
  'users',
  'routes',
  'categories',
  'panels',
  'expenses',
  'tags',
  'expense_tags',
  'expense_reviews',
  'receipts',
])

const VALID_ACTIONS = new Set(['create', 'update', 'delete'])

const MAX_ENTRY_CHARS = 64 * 1024

const RECOVERABLE_TABLES = new Set(['expenses', 'expense_reviews', 'receipts'])

// The server's clock starts the 30 days, so a device with a wrong clock can't erase a file early.
function receiptDeletion(
  db: D1Database,
  userId: string,
  entry: SyncEntry,
  now: string,
): D1PreparedStatement | null {
  if (entry.table_name !== 'receipts') return null
  const payload = JSON.parse(entry.payload) as { deleted_at?: unknown }
  if (payload.deleted_at === undefined) return null
  return db
    .prepare(
      `UPDATE receipt_files SET deleted_at = ?
       WHERE id = ? AND user_id = ? AND NOT EXISTS (SELECT 1 FROM sync_log WHERE id = ?)`,
    )
    .bind(payload.deleted_at === null ? null : now, entry.record_id, userId, entry.id)
}

// Devices ask for everything after the last (server_timestamp, id) they saw. Stamping inside the
// batch, always later than the account's newest entry, means no entry can land behind that position.
function stampNewEntries(db: D1Database, userId: string): D1PreparedStatement {
  return db
    .prepare(
      `UPDATE sync_log SET server_timestamp = (
         SELECT MAX(
           strftime('%Y-%m-%dT%H:%M:%fZ', 'now'),
           COALESCE(strftime('%Y-%m-%dT%H:%M:%fZ', MAX(server_timestamp), '+0.001 seconds'), '')
         ) FROM sync_log WHERE user_id = ?
       )
       WHERE user_id = ? AND server_timestamp IS NULL`,
    )
    .bind(userId, userId)
}

function savedTimestamp(db: D1Database, userId: string, entries: SyncEntry[]): D1PreparedStatement {
  return db
    .prepare(
      `SELECT MAX(server_timestamp) AS server_timestamp FROM sync_log
       WHERE user_id = ? AND id IN (SELECT value FROM json_each(?))`,
    )
    .bind(userId, JSON.stringify(entries.map((entry) => entry.id)))
}

export const syncRoutes = new Hono<AppEnv>()

syncRoutes.use('/*', requireAuth)

syncRoutes.post('/push', async (c) => {
  const userId = c.get('userId')
  const body = await c.req.json<{ entries?: SyncEntry[] }>()

  if (!Array.isArray(body.entries) || body.entries.length === 0) {
    return c.json({ error: 'entries array is required' }, 400)
  }

  if (body.entries.length > MAX_PUSH_ENTRIES) {
    return c.json({ error: `Maximum ${MAX_PUSH_ENTRIES} entries per push` }, 400)
  }

  const db = c.env.DB
  const now = new Date().toISOString()
  const statements = []

  for (const entry of body.entries) {
    if (!VALID_TABLES.has(entry.table_name)) {
      return c.json({ error: `Invalid table: ${entry.table_name}` }, 400)
    }
    if (!VALID_ACTIONS.has(entry.action)) {
      return c.json({ error: `Invalid action: ${entry.action}` }, 400)
    }
    if (JSON.stringify(entry).length > MAX_ENTRY_CHARS) {
      return c.json({ error: 'Each entry can be up to 64 KB' }, 400)
    }

    const deletion = receiptDeletion(db, userId, entry, now)
    if (deletion) statements.push(deletion)

    statements.push(
      db
        .prepare(
          `INSERT INTO sync_log (id, user_id, table_name, record_id, action, payload, local_timestamp, synced_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO NOTHING`,
        )
        .bind(
          entry.id,
          userId,
          entry.table_name,
          entry.record_id,
          entry.action,
          entry.payload,
          entry.local_timestamp,
          now,
        ),
    )
  }

  statements.push(stampNewEntries(db, userId), savedTimestamp(db, userId, body.entries))
  const saved = (await db.batch<{ server_timestamp: string | null }>(statements)).at(-1)

  return c.json({
    ok: true,
    synced: body.entries.length,
    server_timestamp: saved?.results[0]?.server_timestamp,
  })
})

const PULL_PAGE_SIZE = 1000
const PULL_COLUMNS = 'id, table_name, record_id, action, payload, local_timestamp, server_timestamp'

interface PullRow {
  id: string
  table_name: string
  record_id: string
  action: string
  payload: string
  local_timestamp: string
  server_timestamp: string
}

function decodeCursor(cursor: string): { timestamp: string; id: string } {
  const separator = cursor.lastIndexOf('|')
  if (separator === -1) return { timestamp: cursor, id: '' }
  return { timestamp: cursor.slice(0, separator), id: cursor.slice(separator + 1) }
}

function pullStatement(
  db: D1Database,
  userId: string,
  cursor: string | undefined,
  since: string,
  table: string | undefined,
): D1PreparedStatement {
  const tableClause = table && RECOVERABLE_TABLES.has(table) ? ` AND table_name = '${table}'` : ''
  if (cursor === undefined) {
    return db
      .prepare(
        `SELECT ${PULL_COLUMNS} FROM sync_log
         WHERE user_id = ? AND server_timestamp > ?${tableClause}
         ORDER BY server_timestamp ASC, id ASC
         LIMIT ${PULL_PAGE_SIZE}`,
      )
      .bind(userId, since)
  }

  const position = decodeCursor(cursor)
  return db
    .prepare(
      `SELECT ${PULL_COLUMNS} FROM sync_log
       WHERE user_id = ? AND server_timestamp >= ? AND (server_timestamp > ? OR id > ?)${tableClause}
       ORDER BY server_timestamp ASC, id ASC
       LIMIT ${PULL_PAGE_SIZE}`,
    )
    .bind(userId, position.timestamp, position.timestamp, position.id)
}

syncRoutes.get('/pull', async (c) => {
  const statement = pullStatement(
    c.env.DB,
    c.get('userId'),
    c.req.query('cursor'),
    c.req.query('since') ?? '1970-01-01T00:00:00.000Z',
    c.req.query('table'),
  )
  const { results } = await statement.all<PullRow>()

  return c.json({
    entries: results,
    server_timestamp: new Date().toISOString(),
    has_more: results.length === PULL_PAGE_SIZE,
  })
})
