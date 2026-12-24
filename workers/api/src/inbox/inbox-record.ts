/** What to do with an email that just came in. */
export type Turn = 'start' | 'done' | 'busy' | 'over_limit' | 'over_limit_told'

const EMAILS_PER_DAY = 50
const DAY_MS = 24 * 60 * 60 * 1000
const KEEP_MS = 30 * DAY_MS
// A try stores nothing after 8 minutes, so the next one can’t overlap it.
const TRY_MS = 10 * 60 * 1000

const before = (now: Date, ms: number): string => new Date(now.getTime() - ms).toISOString()

// One statement, so that two copies of an email can't both start.
const START = `INSERT INTO inbox_emails (id, user_id, received_at, started_at)
  SELECT ?, ?, ?, ?
  WHERE (SELECT COUNT(*) FROM inbox_emails
         WHERE user_id = ? AND over_limit = 0 AND received_at > ? AND id <> ?) < ?
  ON CONFLICT(id) DO UPDATE SET started_at = excluded.started_at
    WHERE inbox_emails.done_at IS NULL
      AND (inbox_emails.started_at IS NULL OR inbox_emails.started_at < ?)
  RETURNING id`

// One row a day for each person, so they're told once a day.
const OVER_LIMIT = `INSERT INTO inbox_emails (id, user_id, received_at, done_at, over_limit)
  SELECT ?, ?, ?, ?, 1
  WHERE NOT EXISTS (SELECT 1 FROM inbox_emails
                    WHERE user_id = ? AND over_limit = 1 AND received_at > ?)
  ON CONFLICT(id) DO NOTHING
  RETURNING id`

export async function startEmail(
  db: D1Database,
  { id, userId }: { id: string; userId: string },
  now: Date,
): Promise<Turn> {
  const time = now.toISOString()
  const dayAgo = before(now, DAY_MS)
  const started = await db
    .prepare(START)
    .bind(id, userId, time, time, userId, dayAgo, id, EMAILS_PER_DAY, before(now, TRY_MS))
    .first()
  if (started) return 'start'

  const earlier = await db
    .prepare('SELECT done_at FROM inbox_emails WHERE id = ?')
    .bind(id)
    .first<{ done_at: string | null }>()
  if (earlier) return earlier.done_at ? 'done' : 'busy'

  const first = await db.prepare(OVER_LIMIT).bind(id, userId, time, time, userId, dayAgo).first()
  return first ? 'over_limit' : 'over_limit_told'
}

/** For the batch that adds the receipts, so that both happen or neither. */
export function finishEmail(db: D1Database, id: string, now: Date): D1PreparedStatement {
  return db.prepare('UPDATE inbox_emails SET done_at = ? WHERE id = ?').bind(now.toISOString(), id)
}

/**
 * Lets the next try start at once. An email that is done keeps its files, and a try that was
 * started again in the meantime isn't disturbed.
 */
export async function giveUpEmail(
  db: D1Database,
  id: string,
  fileIds: string[],
  startedAt: Date,
): Promise<void> {
  const time = startedAt.toISOString()
  await db.batch([
    db
      .prepare(
        `UPDATE receipt_files SET deleted_at = ?
         WHERE id IN (SELECT value FROM json_each(?)) AND deleted_at IS NULL
           AND user_id = (SELECT user_id FROM inbox_emails
                          WHERE id = ? AND done_at IS NULL AND started_at = ?)`,
      )
      .bind(time, JSON.stringify(fileIds), id, time),
    db
      .prepare(
        `UPDATE inbox_emails SET started_at = NULL
         WHERE id = ? AND done_at IS NULL AND started_at = ?`,
      )
      .bind(id, time),
  ])
}

export async function eraseOldEmails(db: D1Database, now: Date): Promise<void> {
  await db
    .prepare('DELETE FROM inbox_emails WHERE received_at < ?')
    .bind(before(now, KEEP_MS))
    .run()
}
