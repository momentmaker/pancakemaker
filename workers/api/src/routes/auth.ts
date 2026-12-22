import { Hono } from 'hono'
import type { AppEnv } from '../types.js'
import { createToken } from '../lib/jwt.js'
import { sendEmail } from '../lib/resend.js'
import { createAuthToken, MAX_UNUSED, MAX_UNUSED_EMAILED } from '../lib/auth-code.js'
import { requireAuth } from '../middleware/auth.js'
import { limitSignIn } from '../middleware/sign-in-limit.js'
import { DEFAULT_CURRENCY, isValidEmail } from '@pancakemaker/shared'

const TOKEN_EXPIRY_MINUTES = 15
const MAX_FAILED_ATTEMPTS = 5

interface AuthTokenRow {
  id: string
  email: string
  expires_at: string
  used_at: string | null
}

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

function validateTokenRow(
  row: AuthTokenRow | null,
): { valid: false; error: string; status: 401 } | { valid: true; row: AuthTokenRow } {
  if (!row) {
    return { valid: false, error: 'Invalid token', status: 401 }
  }
  if (row.used_at) {
    return { valid: false, error: 'Token already used', status: 401 }
  }
  if (new Date(row.expires_at) < new Date()) {
    return { valid: false, error: 'Token expired', status: 401 }
  }
  return { valid: true, row }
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

  const created = await createAuthToken(
    c.env.DB,
    email,
    TOKEN_EXPIRY_MINUTES,
    MAX_UNUSED_EMAILED,
    ({ token, code }) =>
      sendEmail({
        apiKey,
        from: emailFrom,
        to: email,
        subject: 'Sign in to Pancakemaker',
        html: `
        <div style="font-family: monospace; background: #0a0a0f; color: #e8e8f0; padding: 40px; text-align: center;">
          <h1 style="color: #00ffcc;">Pancakemaker</h1>
          <p>Click below to sign in:</p>
          <a href="${c.env.APP_URL}/auth/verify?token=${token}" style="display: inline-block; margin: 20px 0; padding: 12px 32px; background: #00ffcc; color: #0a0a0f; text-decoration: none; border-radius: 6px; font-weight: bold;">
            Sign In
          </a>
          <div style="margin: 24px 0; padding: 16px; background: #12121a; border-radius: 8px;">
            <p style="color: #8888aa; font-size: 12px; margin: 0 0 8px 0;">Or enter this code in the app:</p>
            <p style="font-size: 32px; letter-spacing: 8px; font-weight: bold; color: #00ffcc; margin: 0;">${code}</p>
          </div>
          <p style="color: #8888aa; font-size: 12px;">This link expires in ${TOKEN_EXPIRY_MINUTES} minutes.</p>
        </div>
      `,
      }),
  )
  if (!created) {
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

  const validation = validateTokenRow(row)
  if (!validation.valid) {
    return c.json({ error: validation.error }, validation.status)
  }

  const result = await completeVerification(db, validation.row, c.env.JWT_SECRET)
  return c.json(result)
})

authRoutes.post('/verify-code', limitSignIn, async (c) => {
  const body = await c.req.json<{ email?: string; code?: string }>()
  const email = body.email?.trim().toLowerCase()
  const code = body.code?.trim()

  if (!email || !code) {
    return c.json({ error: 'Email and code are required' }, 400)
  }

  const db = c.env.DB
  const now = new Date().toISOString()
  await chargeAttempt(db, email, now)
  const row = await db
    .prepare(
      'SELECT id, email, expires_at, used_at FROM auth_tokens WHERE email = ? AND code = ? AND used_at IS NULL AND failed_attempts <= ? ORDER BY created_at DESC LIMIT 1',
    )
    .bind(email, code, MAX_FAILED_ATTEMPTS)
    .first<AuthTokenRow>()

  if (!row) {
    const outcome = await failureReason(db, email, now)
    return c.json(
      { error: outcome === 'locked' ? 'Too many attempts. Request a new code.' : 'Invalid code' },
      401,
    )
  }

  const validation = validateTokenRow(row)
  if (!validation.valid) {
    return c.json({ error: validation.error }, validation.status)
  }

  const result = await completeVerification(db, validation.row, c.env.JWT_SECRET)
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
