import { generateAuthCode } from '@pancakemaker/shared'

export const TOKEN_EXPIRY_MINUTES = 15

// Emailed codes stop first, so they can't use up the ones a signed-in device asks for.
export const MAX_UNUSED_EMAILED = 5
export const MAX_UNUSED = 10

export interface CreatedAuthToken {
  token: string
  code: string
  expiresAt: string
}

/** Returns null when the address already has as many unused codes as it can hold. */
export async function createAuthToken(
  db: D1Database,
  email: string,
  expiryMinutes: number,
  maxUnused: number,
  deliver: (created: CreatedAuthToken) => Promise<unknown> = async () => {},
): Promise<CreatedAuthToken | null> {
  const now = new Date()
  const created = {
    token: crypto.randomUUID(),
    code: generateAuthCode(),
    expiresAt: new Date(now.getTime() + expiryMinutes * 60 * 1000).toISOString(),
  }

  const row = await db
    .prepare(
      `INSERT INTO auth_tokens (id, email, token, expires_at, created_at)
       SELECT ?, ?, ?, ?, ?
       WHERE (
         SELECT COUNT(*) FROM auth_tokens WHERE email = ? AND used_at IS NULL AND expires_at > ?
       ) < ?
       RETURNING id`,
    )
    .bind(
      crypto.randomUUID(),
      email,
      created.token,
      created.expiresAt,
      now.toISOString(),
      email,
      now.toISOString(),
      maxUnused,
    )
    .first<{ id: string }>()
  if (!row) return null

  try {
    await deliver(created)
  } catch (error) {
    await db.prepare('DELETE FROM auth_tokens WHERE id = ?').bind(row.id).run()
    throw error
  }

  // The code only works once it has been delivered.
  await db.prepare('UPDATE auth_tokens SET code = ? WHERE id = ?').bind(created.code, row.id).run()

  return created
}
