export const MAX_CALLS_PER_DAY = 5000
export const MAX_CHANGES_PER_DAY = 2000
export const MAX_ENTRIES_PER_DAY = 10_000

const MAX_IDLE_DAYS = 90

/** Needs the time from idleCutoff as its value. */
export const IS_LIVE = 'disconnected_at IS NULL AND COALESCE(last_used_at, created_at) >= ?'

export type AiAccess = 'read' | 'edit'

export interface AiConnection {
  id: string
  client_name: string
  redirect_host: string
  access: AiAccess
  created_at: string
  last_used_at: string | null
}

export interface NewConnection {
  id: string
  userId: string
  clientId: string
  clientName: string
  redirectHost: string
  access: AiAccess
  now: Date
}

// Apps verified by their domain use one web address as their ID on every computer.
const isSharedClientId = (clientId: string): boolean => /^https:\/\//i.test(clientId)

export const day = (now: Date): string => now.toISOString().slice(0, 10)

/** When the limits of a day start again, as an AI is told. */
export function limitsReset(now: Date): string {
  const reset = new Date(now)
  reset.setUTCHours(24, 0, 0, 0)
  return reset.toISOString().replace('.000', '')
}

export const idleCutoff = (now: Date): string =>
  new Date(now.getTime() - MAX_IDLE_DAYS * 24 * 60 * 60 * 1000).toISOString()

export async function addConnection(db: D1Database, input: NewConnection): Promise<void> {
  const at = input.now.toISOString()
  const endEarlier = db
    .prepare(
      `UPDATE ai_connections SET disconnected_at = ?
       WHERE user_id = ? AND client_id = ? AND disconnected_at IS NULL`,
    )
    .bind(at, input.userId, input.clientId)
  const insert = db
    .prepare(
      `INSERT INTO ai_connections (id, user_id, client_id, client_name, redirect_host, access, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      input.id,
      input.userId,
      input.clientId,
      input.clientName,
      input.redirectHost,
      input.access,
      at,
    )
  await db.batch(isSharedClientId(input.clientId) ? [insert] : [endEarlier, insert])
}

export async function listConnections(
  db: D1Database,
  userId: string,
  now: Date,
): Promise<AiConnection[]> {
  const { results } = await db
    .prepare(
      `SELECT id, client_name, redirect_host, access, created_at, last_used_at
       FROM ai_connections WHERE user_id = ? AND ${IS_LIVE}
       ORDER BY created_at DESC`,
    )
    .bind(userId, idleCutoff(now))
    .all<AiConnection>()
  return results
}

export async function disconnect(
  db: D1Database,
  userId: string,
  id: string,
  now: Date,
): Promise<boolean> {
  const row = await db
    .prepare(
      `UPDATE ai_connections SET disconnected_at = ?
       WHERE id = ? AND user_id = ? AND ${IS_LIVE}
       RETURNING id`,
    )
    .bind(now.toISOString(), id, userId, idleCutoff(now))
    .first<{ id: string }>()
  return row !== null
}

async function countCall(db: D1Database, userId: string, now: Date): Promise<boolean> {
  const row = await db
    .prepare(
      `INSERT INTO ai_usage (user_id, day, calls) VALUES (?, ?, 1)
       ON CONFLICT(user_id, day) DO UPDATE SET calls = calls + 1 WHERE calls < ?
       RETURNING calls`,
    )
    .bind(userId, day(now), MAX_CALLS_PER_DAY)
    .first<{ calls: number }>()
  return row !== null
}

async function liveAccess(
  db: D1Database,
  userId: string,
  id: string,
  now: Date,
): Promise<AiAccess | null> {
  const row = await db
    .prepare(`SELECT access FROM ai_connections WHERE id = ? AND user_id = ? AND ${IS_LIVE}`)
    .bind(id, userId, idleCutoff(now))
    .first<{ access: AiAccess }>()
  return row?.access ?? null
}

/** Only looks: unlike startCall, it counts nothing. */
export async function isConnected(
  db: D1Database,
  userId: string,
  id: string,
  now: Date,
): Promise<boolean> {
  return (await liveAccess(db, userId, id, now)) !== null
}

/** Only looks, like isConnected. */
export async function canEdit(
  db: D1Database,
  userId: string,
  id: string,
  now: Date,
): Promise<boolean> {
  return (await liveAccess(db, userId, id, now)) === 'edit'
}

export async function startCall(
  db: D1Database,
  userId: string,
  connectionId: string,
  now: Date,
): Promise<{ status: 'ok' | 'limit'; access: AiAccess } | { status: 'disconnected' }> {
  const access = await liveAccess(db, userId, connectionId, now)
  if (!access) return { status: 'disconnected' }
  if (!(await countCall(db, userId, now))) return { status: 'limit', access }

  await db
    .prepare('UPDATE ai_connections SET last_used_at = ? WHERE id = ?')
    .bind(now.toISOString(), connectionId)
    .run()
  return { status: 'ok', access }
}
