import type { SyncPullEntry } from '@pancakemaker/ledger/sync-entry'

export interface LogEntry {
  id: string
  table_name: string
  record_id: string
  action: 'create' | 'update' | 'delete'
  payload: string
  local_timestamp: string
}

export interface LogPosition {
  cursor?: string
  since?: string
  table?: string
}

export interface LogPage {
  entries: SyncPullEntry[]
  hasMore: boolean
}

const RECOVERABLE_TABLES = new Set(['expenses', 'expense_reviews', 'receipts'])

// The server's clock starts the 30 days, so a device with a wrong clock can't erase a file early.
function receiptDeletion(
  db: D1Database,
  userId: string,
  entry: LogEntry,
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

export function appendToLog(
  db: D1Database,
  userId: string,
  entries: LogEntry[],
  now: string,
): D1PreparedStatement[] {
  const statements: D1PreparedStatement[] = []

  for (const entry of entries) {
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

  statements.push(stampNewEntries(db, userId))
  return statements
}

const PULL_PAGE_SIZE = 1000
const PULL_COLUMNS = 'id, table_name, record_id, action, payload, local_timestamp, server_timestamp'

export function decodeCursor(cursor: string): { timestamp: string; id: string } {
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

export async function readLog(
  db: D1Database,
  userId: string,
  position: LogPosition,
): Promise<LogPage> {
  const { cursor, since = '1970-01-01T00:00:00.000Z', table } = position
  const { results } = await pullStatement(db, userId, cursor, since, table).all<SyncPullEntry>()
  return { entries: results, hasMore: results.length === PULL_PAGE_SIZE }
}
