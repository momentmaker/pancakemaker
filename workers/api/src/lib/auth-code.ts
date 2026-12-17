import { generateAuthCode } from '@pancakemaker/shared'

export interface CreatedAuthToken {
  token: string
  code: string
  expiresAt: string
}

export async function createAuthToken(
  db: D1Database,
  email: string,
  expiryMinutes: number,
): Promise<CreatedAuthToken> {
  const token = crypto.randomUUID()
  const code = generateAuthCode()
  const now = new Date()
  const expiresAt = new Date(now.getTime() + expiryMinutes * 60 * 1000).toISOString()

  await db
    .prepare(
      'INSERT INTO auth_tokens (id, email, token, code, expires_at, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .bind(crypto.randomUUID(), email, token, code, expiresAt, now.toISOString())
    .run()

  return { token, code, expiresAt }
}
