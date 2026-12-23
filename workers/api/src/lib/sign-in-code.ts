export const CODE_LOCKED = 'Too many attempts. Request a new code.'
export const TOKEN_USED = 'Token already used'

const MAX_FAILED_ATTEMPTS = 5

export interface AuthTokenRow {
  id: string
  email: string
  expires_at: string
  used_at: string | null
}

export type TokenCheck = { ok: true; row: AuthTokenRow } | { ok: false; error: string }

export function checkTokenRow(row: AuthTokenRow | null): TokenCheck {
  if (!row) {
    return { ok: false, error: 'Invalid token' }
  }
  if (row.used_at) {
    return { ok: false, error: TOKEN_USED }
  }
  if (new Date(row.expires_at) < new Date()) {
    return { ok: false, error: 'Token expired' }
  }
  return { ok: true, row }
}

async function chargeAttempt(db: D1Database, email: string, now: string): Promise<void> {
  await db
    .prepare(
      'UPDATE auth_tokens SET failed_attempts = failed_attempts + 1 WHERE email = ? AND used_at IS NULL AND expires_at > ?',
    )
    .bind(email, now)
    .run()
}

async function failureReason(
  db: D1Database,
  email: string,
  now: string,
): Promise<'invalid' | 'locked'> {
  const counts = await db
    .prepare(
      'SELECT COUNT(*) AS outstanding, COALESCE(SUM(CASE WHEN failed_attempts <= ? THEN 1 ELSE 0 END), 0) AS usable FROM auth_tokens WHERE email = ? AND used_at IS NULL AND expires_at > ?',
    )
    .bind(MAX_FAILED_ATTEMPTS, email, now)
    .first<{ outstanding: number; usable: number }>()

  return counts && counts.outstanding > 0 && counts.usable === 0 ? 'locked' : 'invalid'
}

/** Counts a try against every unused code for the email, then finds the code. It isn't used up yet. */
export async function checkSignInCode(
  db: D1Database,
  email: string,
  code: string,
): Promise<TokenCheck> {
  const now = new Date().toISOString()
  await chargeAttempt(db, email, now)
  const row = await db
    .prepare(
      'SELECT id, email, expires_at, used_at FROM auth_tokens WHERE email = ? AND code = ? AND used_at IS NULL AND failed_attempts <= ? ORDER BY created_at DESC LIMIT 1',
    )
    .bind(email, code, MAX_FAILED_ATTEMPTS)
    .first<AuthTokenRow>()

  if (!row) {
    const reason = await failureReason(db, email, now)
    return { ok: false, error: reason === 'locked' ? CODE_LOCKED : 'Invalid code' }
  }
  return checkTokenRow(row)
}

/** Returns false when another request used the code first. */
export async function markCodeUsed(db: D1Database, id: string): Promise<boolean> {
  const row = await db
    .prepare('UPDATE auth_tokens SET used_at = ? WHERE id = ? AND used_at IS NULL RETURNING id')
    .bind(new Date().toISOString(), id)
    .first<{ id: string }>()
  return row !== null
}
