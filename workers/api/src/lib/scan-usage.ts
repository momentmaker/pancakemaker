import type { ReceiptLimits } from './receipt-files.js'

const SITE = 'site'

const month = (now: Date): string => now.toISOString().slice(0, 7)
export const day = (now: Date): string => now.toISOString().slice(0, 10)

export async function take(
  db: D1Database,
  scope: string,
  period: string,
  limit: number,
): Promise<boolean> {
  if (limit < 1) return false
  const row = await db
    .prepare(
      `INSERT INTO scan_usage (scope, period, count) VALUES (?, ?, 1)
       ON CONFLICT(scope, period) DO UPDATE SET count = count + 1 WHERE count < ?
       RETURNING count`,
    )
    .bind(scope, period, limit)
    .first<{ count: number }>()
  return row !== null
}

async function giveBack(db: D1Database, scope: string, period: string): Promise<void> {
  await db
    .prepare('UPDATE scan_usage SET count = count - 1 WHERE scope = ? AND period = ? AND count > 0')
    .bind(scope, period)
    .run()
}

export async function takeScan(
  db: D1Database,
  userId: string,
  limits: ReceiptLimits,
  now: Date,
): Promise<'ok' | 'user' | 'site'> {
  if (!(await take(db, userId, month(now), limits.scansPerUserMonth))) return 'user'
  if (await take(db, SITE, day(now), limits.scansPerSiteDay)) return 'ok'
  await giveBack(db, userId, month(now))
  return 'site'
}

export async function giveScanBack(db: D1Database, userId: string, now: Date): Promise<void> {
  await giveBack(db, userId, month(now))
  await giveBack(db, SITE, day(now))
}

export async function scansThisMonth(db: D1Database, userId: string, now: Date): Promise<number> {
  const row = await db
    .prepare('SELECT count FROM scan_usage WHERE scope = ? AND period = ?')
    .bind(userId, month(now))
    .first<{ count: number }>()
  return row?.count ?? 0
}
