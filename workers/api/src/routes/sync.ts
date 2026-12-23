import { Hono } from 'hono'
import { MAX_PUSH_ENTRIES } from '@pancakemaker/shared'
import type { AppEnv } from '../types.js'
import { requireAuth } from '../middleware/auth.js'
import { appendToLog, readLog, type LogEntry } from '../lib/sync-log.js'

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

function savedTimestamp(db: D1Database, userId: string, entries: LogEntry[]): D1PreparedStatement {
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
  const body = await c.req.json<{ entries?: LogEntry[] }>()

  if (!Array.isArray(body.entries) || body.entries.length === 0) {
    return c.json({ error: 'entries array is required' }, 400)
  }

  if (body.entries.length > MAX_PUSH_ENTRIES) {
    return c.json({ error: `Maximum ${MAX_PUSH_ENTRIES} entries per push` }, 400)
  }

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
  }

  const db = c.env.DB
  const statements = [
    ...appendToLog(db, userId, body.entries, new Date().toISOString()),
    savedTimestamp(db, userId, body.entries),
  ]
  const saved = (await db.batch<{ server_timestamp: string | null }>(statements)).at(-1)

  return c.json({
    ok: true,
    synced: body.entries.length,
    server_timestamp: saved?.results[0]?.server_timestamp,
  })
})

syncRoutes.get('/pull', async (c) => {
  const { entries, hasMore } = await readLog(c.env.DB, c.get('userId'), {
    cursor: c.req.query('cursor'),
    since: c.req.query('since'),
    table: c.req.query('table'),
  })

  return c.json({
    entries,
    server_timestamp: new Date().toISOString(),
    has_more: hasMore,
  })
})
