import { Hono } from 'hono'
import type { AppEnv } from '../types.js'
import { createToken } from '../lib/jwt.js'
import { createAuthToken, MAX_UNUSED, TOKEN_EXPIRY_MINUTES } from '../lib/auth-code.js'
import { checkSignInCode, checkTokenRow, type AuthTokenRow } from '../lib/sign-in-code.js'
import { emailSignInCode } from '../lib/sign-in-email.js'
import { requireAuth } from '../middleware/auth.js'
import { limitSignIn } from '../middleware/sign-in-limit.js'
import { DEFAULT_CURRENCY, isValidEmail } from '@pancakemaker/shared'

async function completeVerification(
  db: D1Database,
  row: AuthTokenRow,
  jwtSecret: string,
): Promise<{ token: string; user: { id: string; email: string; baseCurrency: string } }> {
  await db
    .prepare('UPDATE auth_tokens SET used_at = ? WHERE id = ?')
    .bind(new Date().toISOString(), row.id)
    .run()

  const findUser = () =>
    db
      .prepare('SELECT id, email, base_currency FROM users WHERE email = ?')
      .bind(row.email)
      .first<{ id: string; email: string; base_currency: string }>()

  let user = await findUser()
  if (!user) {
    const now = new Date().toISOString()
    await db
      .prepare(
        'INSERT INTO users (id, email, base_currency, created_at, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(email) DO NOTHING',
      )
      .bind(crypto.randomUUID(), row.email, DEFAULT_CURRENCY, now, now)
      .run()
    user = await findUser()
  }
  if (!user) {
    throw new Error(`User for ${row.email} missing after insert`)
  }

  const jwt = await createToken(user.id, jwtSecret)

  return {
    token: jwt,
    user: { id: user.id, email: user.email, baseCurrency: user.base_currency },
  }
}

export const authRoutes = new Hono<AppEnv>()

authRoutes.post('/magic-link', limitSignIn, async (c) => {
  const body = await c.req.json<{ email?: string }>()
  const email = body.email?.trim().toLowerCase()

  if (!email || !isValidEmail(email)) {
    return c.json({ error: 'Valid email is required' }, 400)
  }

  const apiKey = c.env.RESEND_API_KEY
  if (!apiKey) {
    return c.json(
      { error: 'Email sign-in is not set up on this server', code: 'email_not_configured' },
      503,
    )
  }
  const emailFrom = c.env.EMAIL_FROM
  if (!emailFrom) {
    return c.json({ error: 'EMAIL_FROM must be set when RESEND_API_KEY is set' }, 500)
  }

  const sent = await emailSignInCode(
    c.env.DB,
    { apiKey, from: emailFrom, appUrl: c.env.APP_URL },
    email,
  )
  if (!sent) {
    return c.json(
      {
        error:
          'Too many sign-in codes requested. Open the link in your latest email, or try again in 15 minutes.',
      },
      429,
    )
  }

  return c.json({ ok: true })
})

authRoutes.post('/verify', async (c) => {
  const body = await c.req.json<{ token?: string }>()
  const token = body.token
  if (!token) {
    return c.json({ error: 'Token is required' }, 400)
  }

  const db = c.env.DB
  const row = await db
    .prepare('SELECT id, email, expires_at, used_at FROM auth_tokens WHERE token = ?')
    .bind(token)
    .first<AuthTokenRow>()

  const checked = checkTokenRow(row)
  if (!checked.ok) {
    return c.json({ error: checked.error }, 401)
  }

  const result = await completeVerification(db, checked.row, c.env.JWT_SECRET)
  return c.json(result)
})

authRoutes.post('/verify-code', limitSignIn, async (c) => {
  const body = await c.req.json<{ email?: string; code?: string }>()
  const email = body.email?.trim().toLowerCase()
  const code = body.code?.trim()

  if (!email || !code) {
    return c.json({ error: 'Email and code are required' }, 400)
  }

  const checked = await checkSignInCode(c.env.DB, email, code)
  if (!checked.ok) {
    return c.json({ error: checked.error }, 401)
  }

  const result = await completeVerification(c.env.DB, checked.row, c.env.JWT_SECRET)
  return c.json(result)
})

authRoutes.post('/device-code', requireAuth, async (c) => {
  const db = c.env.DB
  const user = await db
    .prepare('SELECT email FROM users WHERE id = ?')
    .bind(c.get('userId'))
    .first<{ email: string }>()

  if (!user) {
    return c.json({ error: 'User not found' }, 404)
  }

  const created = await createAuthToken(db, user.email, TOKEN_EXPIRY_MINUTES, MAX_UNUSED)
  if (!created) {
    return c.json({ error: 'Too many sign-in codes requested. Try again in 15 minutes.' }, 429)
  }
  return c.json({ email: user.email, code: created.code, expiresAt: created.expiresAt })
})

authRoutes.post('/refresh', requireAuth, async (c) => {
  const user = await c.env.DB.prepare('SELECT id FROM users WHERE id = ?')
    .bind(c.get('userId'))
    .first<{ id: string }>()

  if (!user) {
    return c.json({ error: 'User not found' }, 401)
  }

  return c.json({ token: await createToken(user.id, c.env.JWT_SECRET) })
})
