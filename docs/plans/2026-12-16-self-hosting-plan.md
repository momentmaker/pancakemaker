# Self-Hosting Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let privacy-minded people run their own Pancakemaker on their own Cloudflare account with one command or one AI-agent prompt, with no domain or email provider required.

**Architecture:** Three PRs. PR 1 makes email optional on the server and adds device codes ("Add a device") plus code hardening. PR 2 adds a `packages/selfhost` CLI (`setup`, `doctor`, `sign-in-link`) that drives wrangler through a testable interface and keeps self-hoster settings in gitignored files. PR 3 adds `SELF_HOSTING.md`, a README section with an agent prompt, a `/self-host` command and an `llms.txt` entry.

**Tech Stack:** TypeScript, Hono on Cloudflare Workers, D1, React 19, Vitest, Node 22 built-ins (`node:util` `parseArgs`, `node:readline/promises`, `node:child_process`), wrangler 4.69.

**Spec:** `docs/plans/2026-12-16-self-hosting-design.md`

## Global Constraints

- Run every test with Node 22: prefix commands with `PATH=/opt/homebrew/opt/node@22/bin:$PATH`. The default Node can't load `better-sqlite3`.
- Run the web app's Vitest from `apps/web` (`cd apps/web && npx vitest run …`). Running it from the repo root skips `src/test-setup.ts` and about 100 tests fail falsely. Other packages run from their own directory.
- Never edit an existing migration. The only new migration is `workers/api/migrations/0003_auth_code_attempts.sql`.
- Prettier: single quotes, no semicolons, trailing commas. Run `npx prettier --check .` from the repo root before every push.
- Tests use `// #given`, `// #when`, `// #then` comments and one logical assertion each.
- No comments that restate code. Generated-file headers are fine.
- UI copy uses the typographic apostrophe `’`, matching `Settings.tsx` ("Couldn’t save…").
- American English.
- No new runtime dependencies. `packages/selfhost` may add only the dev dependencies `typescript`, `vitest` and `@types/node`.
- Exact strings from the spec: `'Email sign-in is not set up on this server'`, `code: 'email_not_configured'`, `'Too many attempts. Request a new code.'`, `'Invalid code'`.
- Expiry: 15 minutes for email and device codes, 60 minutes for `sign-in-link`. Lock after 5 wrong guesses.
- Default resource names: Worker `pancakemaker-api`, D1 database `pancakemaker`, Pages project `pancakemaker`.
- One branch per PR. Never commit to `main`. Open PRs and report CI; don't merge (the user merges).
- Commit messages end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. PR bodies end with `🤖 Generated with [Claude Code](https://claude.com/claude-code)`.

## Review Focus

1. **Email typed with capitals or spaces** (` You@Example.com`) on `sign-in-link`: the person should still be able to sign in, because the server lowercases emails on `/auth/verify-code`. Pinned in Task 11.
2. **A damaged `.selfhost.json`** (hand-edited, truncated): setup and doctor should say what's wrong and how to fix it, not print a stack trace. Pinned in Task 9 and Task 13.
3. **Requesting a second device code**: the first code should keep working until it expires, so a person who pressed the button twice isn't confused. Pinned in Task 4.
4. **Wrong guesses spread across several outstanding codes** for the same email: they must still count, or the attempt limit can be bypassed by requesting more codes. Pinned in Task 3.
5. **A secret value leaking into error output** when `wrangler secret put` fails: the Resend key or JWT secret must never appear in the message. Pinned in Task 10.

---

## PR 1: Sign-In Without Email

Branch: `feat/sign-in-without-email`, from `main`.

### Task 1: Shared sign-in code helpers

**Files:**

- Create: `packages/shared/src/auth/codes.ts`
- Create: `packages/shared/src/auth/codes.test.ts`
- Modify: `packages/shared/src/index.ts`

**Interfaces:**

- Produces: `generateAuthCode(): string` (six digits, zero-padded), `isValidEmail(email: string): boolean`, `AUTH_CODE_LENGTH = 6`. Exported from `@pancakemaker/shared`.

- [ ] **Step 1: Create the branch and commit the spec and plan**

```bash
git checkout main && git pull
git checkout -b feat/sign-in-without-email
git add docs/plans/2026-12-16-self-hosting-design.md docs/plans/2026-12-16-self-hosting-plan.md
git commit -m "$(cat <<'EOF'
docs: add self-hosting design and implementation plan

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
EOF
)"
```

- [ ] **Step 2: Write the failing tests**

`packages/shared/src/auth/codes.test.ts`:

```ts
import { describe, it, expect, vi, afterEach } from 'vitest'
import { generateAuthCode, isValidEmail } from './codes.js'

afterEach(() => {
  vi.restoreAllMocks()
})

function stubRandomValues(...values: number[]): void {
  const queue = [...values]
  vi.spyOn(globalThis.crypto, 'getRandomValues').mockImplementation(((array: Uint32Array) => {
    array[0] = queue.shift() ?? 0
    return array
  }) as typeof crypto.getRandomValues)
}

describe('generateAuthCode', () => {
  it('returns six digits every time', () => {
    // #given
    const codes = Array.from({ length: 500 }, () => generateAuthCode())

    // #then
    expect(codes.every((code) => /^\d{6}$/.test(code))).toBe(true)
  })

  it('pads small numbers with leading zeros', () => {
    // #given
    stubRandomValues(42)

    // #when
    const code = generateAuthCode()

    // #then
    expect(code).toBe('000042')
  })

  it('draws again instead of using a value that would favor some codes', () => {
    // #given
    stubRandomValues(4_294_967_295, 7)

    // #when
    const code = generateAuthCode()

    // #then
    expect(code).toBe('000007')
  })
})

describe('isValidEmail', () => {
  it('accepts an ordinary address', () => {
    expect(isValidEmail('you@example.com')).toBe(true)
  })

  it('rejects text without an @', () => {
    expect(isValidEmail('not-an-email')).toBe(false)
  })

  it('rejects an address with a space', () => {
    expect(isValidEmail('you @example.com')).toBe(false)
  })
})
```

- [ ] **Step 3: Run the tests to see them fail**

Run: `cd packages/shared && PATH=/opt/homebrew/opt/node@22/bin:$PATH npx vitest run src/auth/codes.test.ts`
Expected: FAIL, cannot resolve `./codes.js`.

- [ ] **Step 4: Implement**

`packages/shared/src/auth/codes.ts`:

```ts
export const AUTH_CODE_LENGTH = 6

const AUTH_CODE_SPACE = 10 ** AUTH_CODE_LENGTH
const UINT32_RANGE = 2 ** 32
const UNBIASED_LIMIT = UINT32_RANGE - (UINT32_RANGE % AUTH_CODE_SPACE)
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export function generateAuthCode(): string {
  const buffer = new Uint32Array(1)
  for (;;) {
    crypto.getRandomValues(buffer)
    if (buffer[0] < UNBIASED_LIMIT) {
      return String(buffer[0] % AUTH_CODE_SPACE).padStart(AUTH_CODE_LENGTH, '0')
    }
  }
}

export function isValidEmail(email: string): boolean {
  return EMAIL_PATTERN.test(email)
}
```

Add to `packages/shared/src/index.ts`:

```ts
export * from './auth/codes.js'
```

- [ ] **Step 5: Run the tests to see them pass**

Run: `cd packages/shared && PATH=/opt/homebrew/opt/node@22/bin:$PATH npx vitest run src/auth/codes.test.ts`
Expected: PASS, 6 tests.

- [ ] **Step 6: Build shared so the other workspaces see the exports**

Run: `PATH=/opt/homebrew/opt/node@22/bin:$PATH npm run build -w @pancakemaker/shared`
Expected: exits 0.

- [ ] **Step 7: Commit**

```bash
git add packages/shared/src/auth packages/shared/src/index.ts
git commit -m "$(cat <<'EOF'
feat: add secure sign-in code generation to shared

Codes came from Math.random(). A shared generator lets the API and the
upcoming self-host CLI create codes the same way.

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
EOF
)"
```

### Task 2: Optional email and a configurable sender

**Files:**

- Create: `workers/api/src/lib/auth-code.ts`
- Modify: `workers/api/src/types.ts`
- Modify: `workers/api/src/lib/resend.ts`
- Modify: `workers/api/src/routes/auth.ts`
- Modify: `workers/api/src/test-d1.ts`
- Modify: `workers/api/src/index.test.ts` (the `env()` fixture)
- Modify: `workers/api/src/routes/auth.test.ts`
- Modify: `workers/api/wrangler.toml`

**Interfaces:**

- Consumes: `generateAuthCode`, `isValidEmail` from `@pancakemaker/shared`.
- Produces: `createAuthToken(db: D1Database, email: string, expiryMinutes: number): Promise<{ token: string; code: string; expiresAt: string }>`. `TestD1.insertAuthToken({ id, email, token, code?, expiresAt? })` and `TestD1.authTokenCount(): number`. `Bindings.RESEND_API_KEY` and `Bindings.EMAIL_FROM` become optional.

- [ ] **Step 1: Extend the test database helper**

In `workers/api/src/test-d1.ts`, change the `TestD1` interface and the token helpers:

```ts
export interface TestD1 {
  db: D1Database
  insertSyncEntry(entry: {
    id: string
    user_id: string
    server_timestamp: string
    table_name?: string
  }): void
  insertAuthToken(token: {
    id: string
    email: string
    token: string
    code?: string
    expiresAt?: string
  }): void
  authTokenCount(): number
}
```

Replace the `insertToken` statement:

```ts
const insertToken = sqlite.prepare(
  `INSERT INTO auth_tokens (id, email, token, code, expires_at, created_at)
   VALUES (?, ?, ?, ?, ?, '2026-01-01T00:00:00.000Z')`,
)
const countTokens = sqlite.prepare('SELECT COUNT(*) AS n FROM auth_tokens')
```

Replace `insertAuthToken` in the returned object, and add `authTokenCount`:

```ts
    insertAuthToken: ({ id, email, token, code = null, expiresAt = '2099-01-01T00:00:00.000Z' }) => {
      insertToken.run(id, email, token, code, expiresAt)
    },
    authTokenCount: () => (countTokens.get() as { n: number }).n,
```

- [ ] **Step 2: Write the failing tests**

In `workers/api/src/routes/auth.test.ts`, change the first import to include `vi` and `afterEach`, and add a `post` helper below `verify`:

```ts
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
```

```ts
afterEach(() => {
  vi.restoreAllMocks()
})

async function post(
  path: string,
  body: unknown,
  options: { env?: Record<string, unknown>; jwt?: string } = {},
): Promise<Response> {
  return app.request(
    path,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(options.jwt ? { Authorization: `Bearer ${options.jwt}` } : {}),
      },
      body: JSON.stringify(body),
    },
    { DB: d1.db, JWT_SECRET, ...options.env },
  )
}
```

Append:

```ts
describe('POST /auth/magic-link without email set up', () => {
  it('tells the app that email sign-in is not set up', async () => {
    // #when
    const res = await post('/auth/magic-link', { email: 'you@example.com' })

    // #then
    expect({ status: res.status, body: await res.json() }).toEqual({
      status: 503,
      body: { error: 'Email sign-in is not set up on this server', code: 'email_not_configured' },
    })
  })

  it('creates no sign-in code', async () => {
    // #when
    await post('/auth/magic-link', { email: 'you@example.com' })

    // #then
    expect(d1.authTokenCount()).toBe(0)
  })
})

describe('POST /auth/magic-link with email set up', () => {
  it('sends sign-in emails from EMAIL_FROM', async () => {
    // #given
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(JSON.stringify({ id: 'email-1' }), { status: 200 }))

    // #when
    await post(
      '/auth/magic-link',
      { email: 'you@example.com' },
      { env: { RESEND_API_KEY: 're_test', EMAIL_FROM: 'Family Ledger <ledger@example.org>' } },
    )

    // #then
    const sent = JSON.parse(String(fetchSpy.mock.calls[0][1]?.body)) as { from: string }
    expect(sent.from).toBe('Family Ledger <ledger@example.org>')
  })

  it('names EMAIL_FROM when the Resend key is set without a sender', async () => {
    // #when
    const res = await post(
      '/auth/magic-link',
      { email: 'you@example.com' },
      { env: { RESEND_API_KEY: 're_test' } },
    )

    // #then
    const body = (await res.json()) as { error: string }
    expect({ status: res.status, namesSetting: body.error.includes('EMAIL_FROM') }).toEqual({
      status: 500,
      namesSetting: true,
    })
  })
})
```

In `workers/api/src/index.test.ts`, add the sender to the `env()` fixture so the existing magic-link test keeps describing a fully configured server:

```ts
function env(dbOverrides?: Record<string, unknown>) {
  return {
    DB: createMockDb(dbOverrides),
    RESEND_API_KEY: 'test-resend-key',
    EMAIL_FROM: 'pancakemaker <noreply@pancakemaker.com>',
    JWT_SECRET,
    APP_URL: 'http://localhost:5173',
    ENVIRONMENT: 'test',
  }
}
```

- [ ] **Step 3: Run the tests to see them fail**

Run: `cd workers/api && PATH=/opt/homebrew/opt/node@22/bin:$PATH npx vitest run src/routes/auth.test.ts`
Expected: FAIL. The 503 test gets 500 (the Resend call fails), and the sender test sees `noreply@pancakemaker.com`.

- [ ] **Step 4: Implement**

`workers/api/src/types.ts`:

```ts
export type Bindings = {
  DB: D1Database
  RESEND_API_KEY?: string
  EMAIL_FROM?: string
  JWT_SECRET: string
  APP_URL: string
  ENVIRONMENT: string
}
```

`workers/api/src/lib/auth-code.ts`:

```ts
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
```

`workers/api/src/lib/resend.ts`: add `from` to the params and send it.

```ts
interface SendEmailParams {
  apiKey: string
  from: string
  to: string
  subject: string
  html: string
}
```

```ts
    body: JSON.stringify({
      from: params.from,
      to: params.to,
      subject: params.subject,
      html: params.html,
    }),
```

`workers/api/src/routes/auth.ts`: update the imports.

```ts
import { DEFAULT_CURRENCY, isValidEmail } from '@pancakemaker/shared'
import { createAuthToken } from '../lib/auth-code.js'
```

Replace the start of the `/magic-link` handler, from `const body = …` down to and including the `.run()` of the insert, with:

```ts
authRoutes.post('/magic-link', async (c) => {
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

  const { token, code } = await createAuthToken(c.env.DB, email, TOKEN_EXPIRY_MINUTES)
```

In the same handler, pass the key and sender to `sendEmail`:

```ts
  await sendEmail({
    apiKey,
    from: emailFrom,
    to: email,
```

Leave the email HTML and `return c.json({ ok: true })` unchanged.

`workers/api/wrangler.toml`:

```toml
[vars]
ENVIRONMENT = "production"
APP_URL = "https://pancakemaker.com"
EMAIL_FROM = "pancakemaker <noreply@pancakemaker.com>"
```

- [ ] **Step 5: Run the API tests to see them pass**

Run: `cd workers/api && PATH=/opt/homebrew/opt/node@22/bin:$PATH npx vitest run`
Expected: PASS, including the existing `index.test.ts` magic-link tests.

- [ ] **Step 6: Type-check**

Run: `cd workers/api && PATH=/opt/homebrew/opt/node@22/bin:$PATH npx tsc --noEmit`
Expected: exits 0.

- [ ] **Step 7: Commit**

```bash
git add workers/api
git commit -m "$(cat <<'EOF'
feat: make email sign-in optional and the sender configurable

Forks couldn't send from noreply@pancakemaker.com, and email was the only
way in. A server without a Resend key now says so clearly, and EMAIL_FROM
sets the sender.

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
EOF
)"
```

### Task 3: Lock a code after five wrong guesses

**Files:**

- Create: `workers/api/migrations/0003_auth_code_attempts.sql`
- Modify: `workers/api/src/routes/auth.ts` (the `/verify-code` handler)
- Modify: `workers/api/src/routes/auth.test.ts`

**Interfaces:**

- Consumes: `post()` test helper and `TestD1.insertAuthToken` with `code` from Task 2.
- Produces: `auth_tokens.failed_attempts INTEGER NOT NULL DEFAULT 0`.

- [ ] **Step 1: Write the failing tests**

Append to `workers/api/src/routes/auth.test.ts`:

```ts
describe('POST /auth/verify-code attempt limit', () => {
  const email = 'you@example.com'

  async function guess(code: string, who = email): Promise<Response> {
    return post('/auth/verify-code', { email: who, code })
  }

  async function guessWrong(times: number): Promise<void> {
    for (let i = 0; i < times; i++) {
      await guess('000000')
    }
  }

  it('refuses the right code after five wrong guesses', async () => {
    // #given
    d1.insertAuthToken({ id: 'tok-1', email, token: 'link-1', code: '123456' })
    await guessWrong(5)

    // #when
    const res = await guess('123456')

    // #then
    expect({ status: res.status, body: await res.json() }).toEqual({
      status: 401,
      body: { error: 'Too many attempts. Request a new code.' },
    })
  })

  it('still accepts the right code after four wrong guesses', async () => {
    // #given
    d1.insertAuthToken({ id: 'tok-1', email, token: 'link-1', code: '123456' })
    await guessWrong(4)

    // #when
    const res = await guess('123456')

    // #then
    expect(res.status).toBe(200)
  })

  it('counts wrong guesses against every outstanding code for the email', async () => {
    // #given
    d1.insertAuthToken({ id: 'tok-1', email, token: 'link-1', code: '111111' })
    d1.insertAuthToken({ id: 'tok-2', email, token: 'link-2', code: '222222' })
    await guessWrong(5)

    // #when
    const res = await guess('222222')

    // #then
    expect(res.status).toBe(401)
  })

  it('calls the code invalid when the email has no outstanding codes', async () => {
    // #when
    const res = await guess('123456', 'nobody@example.com')

    // #then
    expect(await res.json()).toEqual({ error: 'Invalid code' })
  })
})
```

- [ ] **Step 2: Run the tests to see them fail**

Run: `cd workers/api && PATH=/opt/homebrew/opt/node@22/bin:$PATH npx vitest run src/routes/auth.test.ts`
Expected: FAIL. The first test gets 200, the third gets 200, and the last gets `'Invalid token'`.

- [ ] **Step 3: Add the migration**

`workers/api/migrations/0003_auth_code_attempts.sql`:

```sql
ALTER TABLE auth_tokens ADD COLUMN failed_attempts INTEGER NOT NULL DEFAULT 0;
```

- [ ] **Step 4: Implement the limit**

In `workers/api/src/routes/auth.ts`, add below `TOKEN_EXPIRY_MINUTES`:

```ts
const MAX_FAILED_ATTEMPTS = 5
```

Add above `export const authRoutes`:

```ts
async function recordFailedAttempt(db: D1Database, email: string): Promise<'invalid' | 'locked'> {
  const now = new Date().toISOString()
  await db
    .prepare(
      'UPDATE auth_tokens SET failed_attempts = failed_attempts + 1 WHERE email = ? AND used_at IS NULL AND expires_at > ? AND failed_attempts < ?',
    )
    .bind(email, now, MAX_FAILED_ATTEMPTS)
    .run()

  const counts = await db
    .prepare(
      'SELECT COUNT(*) AS outstanding, COALESCE(SUM(CASE WHEN failed_attempts < ? THEN 1 ELSE 0 END), 0) AS usable FROM auth_tokens WHERE email = ? AND used_at IS NULL AND expires_at > ?',
    )
    .bind(MAX_FAILED_ATTEMPTS, email, now)
    .first<{ outstanding: number; usable: number }>()

  return counts && counts.outstanding > 0 && counts.usable === 0 ? 'locked' : 'invalid'
}
```

In the `/verify-code` handler, replace the lookup and the validation with:

```ts
const db = c.env.DB
const row = await db
  .prepare(
    'SELECT id, email, expires_at, used_at FROM auth_tokens WHERE email = ? AND code = ? AND used_at IS NULL AND failed_attempts < ? ORDER BY created_at DESC LIMIT 1',
  )
  .bind(email, code, MAX_FAILED_ATTEMPTS)
  .first<AuthTokenRow>()

if (!row) {
  const outcome = await recordFailedAttempt(db, email)
  return c.json(
    { error: outcome === 'locked' ? 'Too many attempts. Request a new code.' : 'Invalid code' },
    401,
  )
}

const validation = validateTokenRow(row)
if (!validation.valid) {
  return c.json({ error: validation.error }, validation.status)
}
```

Keep the `completeVerification` call and the final `return c.json(result)` unchanged.

- [ ] **Step 5: Run the API tests to see them pass**

Run: `cd workers/api && PATH=/opt/homebrew/opt/node@22/bin:$PATH npx vitest run`
Expected: PASS. The existing `index.test.ts` test "rejects invalid code" still sees `'Invalid code'`, and "rejects expired code" still sees `'Token expired'`.

- [ ] **Step 6: Commit**

```bash
git add workers/api
git commit -m "$(cat <<'EOF'
fix: lock sign-in codes after five wrong guesses

A 6-digit code could be guessed for 15 minutes with no limit. Wrong
guesses now count against every outstanding code for the email.

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
EOF
)"
```

### Task 4: Device codes for signed-in users

**Files:**

- Modify: `workers/api/src/routes/auth.ts`
- Modify: `workers/api/src/routes/auth.test.ts`

**Interfaces:**

- Consumes: `createAuthToken` (Task 2), `requireAuth` from `workers/api/src/middleware/auth.ts`.
- Produces: `POST /auth/device-code` → `200 { email: string; code: string; expiresAt: string }`, `401` without a valid token, `404` when the user doesn't exist.

- [ ] **Step 1: Write the failing tests**

In `workers/api/src/routes/auth.test.ts`, add `import { sign } from 'hono/jwt'` to the imports, then append:

```ts
describe('POST /auth/device-code', () => {
  interface SignedIn {
    token: string
    user: { id: string }
  }

  async function signIn(email: string): Promise<SignedIn> {
    d1.insertAuthToken({ id: `tok-${email}`, email, token: `link-${email}` })
    return (await verify(`link-${email}`)).json() as Promise<SignedIn>
  }

  async function requestDeviceCode(jwt: string): Promise<{ email: string; code: string }> {
    return (await post('/auth/device-code', {}, { jwt })).json() as Promise<{
      email: string
      code: string
    }>
  }

  it('rejects requests without a sign-in token', async () => {
    // #when
    const res = await post('/auth/device-code', {})

    // #then
    expect(res.status).toBe(401)
  })

  it('signs a new device in as the same user', async () => {
    // #given
    const first = await signIn('you@example.com')
    const device = await requestDeviceCode(first.token)

    // #when
    const res = await post('/auth/verify-code', { email: device.email, code: device.code })

    // #then
    const second = (await res.json()) as SignedIn
    expect(second.user.id).toBe(first.user.id)
  })

  it('keeps an earlier device code working after a newer one is requested', async () => {
    // #given
    const first = await signIn('you@example.com')
    const earlier = await requestDeviceCode(first.token)
    await requestDeviceCode(first.token)

    // #when
    const res = await post('/auth/verify-code', { email: earlier.email, code: earlier.code })

    // #then
    expect(res.status).toBe(200)
  })

  it('returns 404 when the signed-in user no longer exists', async () => {
    // #given
    const now = Math.floor(Date.now() / 1000)
    const jwt = await sign({ sub: 'ghost', iat: now, exp: now + 3600 }, JWT_SECRET)

    // #when
    const res = await post('/auth/device-code', {}, { jwt })

    // #then
    expect(res.status).toBe(404)
  })
})
```

- [ ] **Step 2: Run the tests to see them fail**

Run: `cd workers/api && PATH=/opt/homebrew/opt/node@22/bin:$PATH npx vitest run src/routes/auth.test.ts`
Expected: FAIL with 404 responses (the route doesn't exist).

- [ ] **Step 3: Implement**

In `workers/api/src/routes/auth.ts`, add the import:

```ts
import { requireAuth } from '../middleware/auth.js'
```

Append at the end of the file:

```ts
authRoutes.post('/device-code', requireAuth, async (c) => {
  const db = c.env.DB
  const user = await db
    .prepare('SELECT email FROM users WHERE id = ?')
    .bind(c.get('userId'))
    .first<{ email: string }>()

  if (!user) {
    return c.json({ error: 'User not found' }, 404)
  }

  const { code, expiresAt } = await createAuthToken(db, user.email, TOKEN_EXPIRY_MINUTES)
  return c.json({ email: user.email, code, expiresAt })
})
```

- [ ] **Step 4: Run the API tests to see them pass**

Run: `cd workers/api && PATH=/opt/homebrew/opt/node@22/bin:$PATH npx vitest run`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add workers/api
git commit -m "$(cat <<'EOF'
feat: let signed-in users create a code for a new device

Without email, a new device had no way to sign in. A signed-in device can
now hand out a short-lived code that works with the existing code screen.

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
EOF
)"
```

### Task 5: Sign-in screen for servers without email

**Files:**

- Modify: `apps/web/src/sync/api-client.ts`
- Modify: `apps/web/src/views/Login.tsx`
- Modify: `apps/web/src/views/Login.test.tsx`

**Interfaces:**

- Produces: `ApiResult<T>` failures carry `code?: string`. `EMAIL_NOT_CONFIGURED = 'email_not_configured'`. `interface DeviceCode { email: string; code: string; expiresAt: string }`. `createDeviceCode(): Promise<ApiResult<DeviceCode>>` (used in Task 6).

- [ ] **Step 1: Write the failing tests**

Append inside the `describe('Login', …)` block of `apps/web/src/views/Login.test.tsx`:

```ts
  function mockServerWithoutEmail(): void {
    vi.spyOn(globalThis, 'fetch').mockImplementation(
      async () =>
        new Response(
          JSON.stringify({
            error: 'Email sign-in is not set up on this server',
            code: 'email_not_configured',
          }),
          { status: 503 },
        ),
    )
  }

  function submitEmail(email: string): void {
    fireEvent.change(screen.getByPlaceholderText('you@example.com'), {
      target: { value: email },
    })
    fireEvent.submit(screen.getByPlaceholderText('you@example.com').closest('form')!)
  }

  it('asks for a code from a signed-in device when the server has no email', async () => {
    // #given
    mockServerWithoutEmail()
    renderWithProviders(<Login />, '/login')

    // #when
    submitEmail('you@example.com')

    // #then
    expect(await screen.findByText(/Settings → Add a device/)).toBeTruthy()
  })

  it('hides the mail app button when the server has no email', async () => {
    // #given
    mockServerWithoutEmail()
    renderWithProviders(<Login />, '/login')

    // #when
    submitEmail('you@example.com')
    await screen.findByText(/Settings → Add a device/)

    // #then
    expect(screen.queryByText('Open Mail App')).toBeNull()
  })
```

- [ ] **Step 2: Run the tests to see them fail**

Run: `cd apps/web && PATH=/opt/homebrew/opt/node@22/bin:$PATH npx vitest run --environment jsdom src/views/Login.test.tsx`
Expected: FAIL. The page shows the 503 error text instead.

- [ ] **Step 3: Implement the API client changes**

In `apps/web/src/sync/api-client.ts`, replace the `ApiResult` type:

```ts
type ApiResult<T> = { success: true; data: T } | { success: false; error: string; code?: string }

export const EMAIL_NOT_CONFIGURED = 'email_not_configured'
```

In `requestMagicLink`, replace the `if (!res.ok) { … }` block:

```ts
if (!res.ok) {
  const body = (await res.json().catch(() => ({}))) as { error?: string; code?: string }
  return { success: false, error: body.error ?? `HTTP ${res.status}`, code: body.code }
}
```

Append:

```ts
export interface DeviceCode {
  email: string
  code: string
  expiresAt: string
}

export async function createDeviceCode(): Promise<ApiResult<DeviceCode>> {
  return apiRequest<DeviceCode>('/auth/device-code', { method: 'POST' })
}
```

- [ ] **Step 4: Implement the sign-in screen**

In `apps/web/src/views/Login.tsx`, add `EMAIL_NOT_CONFIGURED` to the `../sync/api-client` import. Add state below `sent`:

```ts
const [emailUnavailable, setEmailUnavailable] = useState(false)
```

In `handleSubmit`, replace the `if (result.success) { … } else { … }` block:

```ts
if (result.success) {
  setSent(true)
} else if (result.code === EMAIL_NOT_CONFIGURED) {
  setEmailUnavailable(true)
  setSent(true)
} else {
  setError(result.error)
}
```

In `resetToEmail`, add `setEmailUnavailable(false)`.

In the `sent` branch, replace the two paragraphs "Enter the code from your email" and "We sent a code to …" with:

```tsx
{
  emailUnavailable ? (
    <>
      <p className="text-sm text-text-primary">Enter a sign-in code</p>
      <p className="mt-1 text-xs text-text-muted">
        This server doesn’t send email. On a device that’s already signed in, open Settings → Add a
        device, then enter the code here.
      </p>
      <p className="mt-2 text-xs text-text-muted">
        No signed-in device yet? Whoever set up this server can create a sign-in link for you.
      </p>
    </>
  ) : (
    <>
      <p className="text-sm text-text-primary">Enter the code from your email</p>
      <p className="mt-1 text-xs text-text-muted">
        We sent a code to <span className="text-text-primary">{email}</span>
      </p>
    </>
  )
}
```

Wrap the **Open Mail App** link so it only renders with email:

```tsx
{
  !emailUnavailable && (
    <a
      href="mailto:"
      className="mt-4 inline-block rounded-md border border-border-dim px-4 py-2 text-sm text-text-secondary transition-colors hover:border-neon-cyan hover:text-neon-cyan"
    >
      Open Mail App
    </a>
  )
}
```

- [ ] **Step 5: Run the tests to see them pass**

Run: `cd apps/web && PATH=/opt/homebrew/opt/node@22/bin:$PATH npx vitest run --environment jsdom src/views/Login.test.tsx`
Expected: PASS, 3 tests. The `findByText(/enter the code/i)` in the existing test still matches "Enter the code from your email".

- [ ] **Step 6: Commit**

```bash
git add apps/web/src/sync/api-client.ts apps/web/src/views/Login.tsx apps/web/src/views/Login.test.tsx
git commit -m "$(cat <<'EOF'
feat: guide sign-in on servers that don't send email

Instead of a raw 503 error, the sign-in screen explains how to get a code
from a signed-in device or from whoever set up the server.

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
EOF
)"
```

### Task 6: Add a device panel in Settings

**Files:**

- Create: `apps/web/src/components/AddDevicePanel.tsx`
- Create: `apps/web/src/components/AddDevicePanel.test.tsx`
- Modify: `apps/web/src/views/Settings.tsx`

**Interfaces:**

- Consumes: `createDeviceCode`, `DeviceCode`, `storeToken` from `../sync/api-client` (Task 5). `Button` from `./Button`.
- Produces: `export function AddDevicePanel(): JSX.Element` (no props).

- [ ] **Step 1: Write the failing tests**

`apps/web/src/components/AddDevicePanel.test.tsx`:

```tsx
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { AddDevicePanel } from './AddDevicePanel.js'
import { storeToken } from '../sync/api-client.js'

function respondWith(status: number, body: unknown): void {
  vi.spyOn(globalThis, 'fetch').mockImplementation(
    async () => new Response(JSON.stringify(body), { status }),
  )
}

function minutesFromNow(minutes: number): string {
  return new Date(Date.now() + minutes * 60_000).toISOString()
}

function requestCode(): void {
  render(<AddDevicePanel />)
  fireEvent.click(screen.getByRole('button', { name: 'Add a device' }))
}

beforeEach(() => {
  localStorage.clear()
  storeToken('jwt')
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('AddDevicePanel', () => {
  it('shows the code after requesting one', async () => {
    // #given
    respondWith(200, { email: 'you@example.com', code: '482913', expiresAt: minutesFromNow(15) })

    // #when
    requestCode()

    // #then
    expect(await screen.findByText('482913')).toBeTruthy()
  })

  it('names the account to sign in with', async () => {
    // #given
    respondWith(200, { email: 'you@example.com', code: '482913', expiresAt: minutesFromNow(15) })

    // #when
    requestCode()

    // #then
    expect(await screen.findByText('you@example.com')).toBeTruthy()
  })

  it('shows how long the code lasts', async () => {
    // #given
    respondWith(200, { email: 'you@example.com', code: '482913', expiresAt: minutesFromNow(15) })

    // #when
    requestCode()

    // #then
    expect(await screen.findByText(/Expires in 1[45]:\d\d/)).toBeTruthy()
  })

  it('offers a new code once the code has expired', async () => {
    // #given
    respondWith(200, { email: 'you@example.com', code: '482913', expiresAt: minutesFromNow(-1) })

    // #when
    requestCode()

    // #then
    expect(await screen.findByRole('button', { name: 'New code' })).toBeTruthy()
  })

  it('shows the server error when the request fails', async () => {
    // #given
    respondWith(500, { error: 'Server error' })

    // #when
    requestCode()

    // #then
    expect(await screen.findByText('Server error')).toBeTruthy()
  })
})
```

- [ ] **Step 2: Run the tests to see them fail**

Run: `cd apps/web && PATH=/opt/homebrew/opt/node@22/bin:$PATH npx vitest run --environment jsdom src/components/AddDevicePanel.test.tsx`
Expected: FAIL, cannot resolve `./AddDevicePanel.js`.

- [ ] **Step 3: Implement**

`apps/web/src/components/AddDevicePanel.tsx`:

```tsx
import { useEffect, useState } from 'react'
import { Button } from './Button'
import { createDeviceCode, type DeviceCode } from '../sync/api-client'

type PanelState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ready'; deviceCode: DeviceCode }
  | { status: 'error'; message: string }

function secondsUntil(iso: string, now: number): number {
  return Math.max(0, Math.ceil((new Date(iso).getTime() - now) / 1000))
}

function formatCountdown(totalSeconds: number): string {
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return `${minutes}:${String(seconds).padStart(2, '0')}`
}

export function AddDevicePanel() {
  const [state, setState] = useState<PanelState>({ status: 'idle' })
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    if (state.status !== 'ready') return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [state.status])

  async function requestCode(): Promise<void> {
    setState({ status: 'loading' })
    const result = await createDeviceCode()
    setNow(Date.now())
    setState(
      result.success
        ? { status: 'ready', deviceCode: result.data }
        : { status: 'error', message: result.error },
    )
  }

  if (state.status === 'idle') {
    return (
      <Button variant="secondary" onClick={() => void requestCode()}>
        Add a device
      </Button>
    )
  }

  if (state.status === 'loading') {
    return <p className="text-xs text-text-muted">Creating a code…</p>
  }

  if (state.status === 'error') {
    return (
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs text-red-400">{state.message}</p>
        <Button variant="ghost" onClick={() => void requestCode()}>
          Try again
        </Button>
      </div>
    )
  }

  const remaining = secondsUntil(state.deviceCode.expiresAt, now)
  if (remaining === 0) {
    return (
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs text-text-muted">That code expired.</p>
        <Button variant="secondary" onClick={() => void requestCode()}>
          New code
        </Button>
      </div>
    )
  }

  return (
    <div className="rounded-md border border-border-dim bg-bg-secondary p-4 text-center">
      <p className="font-mono text-3xl font-bold tracking-[0.3em] text-neon-cyan">
        {state.deviceCode.code}
      </p>
      <p className="mt-2 text-xs text-text-muted">Expires in {formatCountdown(remaining)}</p>
      <p className="mt-3 text-xs text-text-secondary">
        On the new device, choose Sign in, enter{' '}
        <span className="text-text-primary">{state.deviceCode.email}</span>, then this code.
      </p>
    </div>
  )
}
```

In `apps/web/src/views/Settings.tsx`, import the panel:

```ts
import { AddDevicePanel } from '../components/AddDevicePanel'
```

In the signed-in branch of the Cloud Sync card, after the `<div className="mt-2 flex items-center justify-between">…</div>` that holds **Sync now** and **Sign out**, add:

```tsx
<div className="mt-3">
  <AddDevicePanel />
</div>
```

- [ ] **Step 4: Run the tests to see them pass**

Run: `cd apps/web && PATH=/opt/homebrew/opt/node@22/bin:$PATH npx vitest run --environment jsdom src/components/AddDevicePanel.test.tsx`
Expected: PASS, 5 tests.

- [ ] **Step 5: Commit**

```bash
git add apps/web/src/components/AddDevicePanel.tsx apps/web/src/components/AddDevicePanel.test.tsx apps/web/src/views/Settings.tsx
git commit -m "$(cat <<'EOF'
feat: add a device from Settings with a short-lived code

Signing in on a new phone or laptop no longer depends on email. The panel
shows the code, the account to use and a countdown.

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
EOF
)"
```

### Task 7: Apply D1 migrations on deploy, verify and open PR 1

**Files:**

- Modify: `.github/workflows/deploy.yml`

- [ ] **Step 1: Add the migration step**

In `.github/workflows/deploy.yml`, in the `deploy-api` job, insert before the `Deploy Worker` step:

```yaml
- name: Apply D1 migrations
  working-directory: workers/api
  run: npx wrangler d1 migrations apply pancakemaker --remote
  env:
    CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}
    CLOUDFLARE_ACCOUNT_ID: ${{ secrets.CLOUDFLARE_ACCOUNT_ID }}
```

Indent it to match the other steps in that job.

- [ ] **Step 2: Run the full build and test suite**

Run: `PATH=/opt/homebrew/opt/node@22/bin:$PATH npm run build && PATH=/opt/homebrew/opt/node@22/bin:$PATH npm run test`
Expected: both exit 0. Turbo runs each workspace's tests from its own directory, so the web suite picks up its setup file.

- [ ] **Step 3: Check formatting**

Run: `npx prettier --check .`
Expected: "All matched files use Prettier code style!" If not, run `npx prettier --write` on the listed files, re-run, and include them in the commit.

- [ ] **Step 4: Commit and push**

```bash
git add .github/workflows/deploy.yml
git commit -m "$(cat <<'EOF'
ci: apply D1 migrations before deploying the Worker

Migrations were applied by hand. Migration 0003 must run before the new
attempt-limit code reaches production.

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
EOF
)"
git push -u origin feat/sign-in-without-email
```

- [ ] **Step 5: Open the PR and report CI**

```bash
gh pr create --title "Sign in without email: device codes and code hardening" --body "$(cat <<'EOF'
## Summary

- Email sign-in is optional. Without `RESEND_API_KEY`, `/auth/magic-link` returns 503 `email_not_configured`, and the sign-in screen explains how to get a code from a signed-in device.
- `EMAIL_FROM` sets the sender. Production keeps `noreply@pancakemaker.com` through `wrangler.toml`.
- New `POST /auth/device-code` and an **Add a device** panel in Settings.
- Codes come from `crypto.getRandomValues` and lock after 5 wrong guesses (migration `0003`).
- `deploy.yml` applies D1 migrations before deploying the Worker.

## Before tagging a release

The `CLOUDFLARE_API_TOKEN` secret needs **D1: Edit**. Without it, the release stops at the new migration step, before anything is deployed.

Spec: `docs/plans/2026-12-16-self-hosting-design.md`

🤖 Generated with [Claude Code](https://claude.com/claude-code)
EOF
)"
gh pr checks --watch
```

Report the PR URL and the CI result to the user. Don't merge.

---

## PR 2: The Self-Host CLI

Branch: `feat/selfhost-cli`. Start from `main` after PR 1 is merged. If PR 1 isn't merged yet, branch from `feat/sign-in-without-email` and open the PR against that branch.

### Task 8: Package scaffold and argument parsing

**Files:**

- Create: `packages/selfhost/package.json`
- Create: `packages/selfhost/tsconfig.json`
- Create: `packages/selfhost/vitest.config.ts`
- Create: `packages/selfhost/src/errors.ts`
- Create: `packages/selfhost/src/args.ts`
- Create: `packages/selfhost/src/args.test.ts`
- Modify: `package.json` (root scripts)
- Modify: `.gitignore`

**Interfaces:**

- Produces:
  - `class CliError extends Error { constructor(message: string, hint?: string); readonly hint?: string }`
  - `class UsageError extends CliError`
  - `class MissingInputError extends CliError { constructor(what: string, how: string) }`, with message `` `Missing ${what}. ${how}` ``
  - `type Command = 'setup' | 'doctor' | 'sign-in-link'`
  - `interface CliOptions { email?: string; yes: boolean; accountId?: string; workerName?: string; databaseName?: string; pagesProject?: string; appUrl?: string; apiUrl?: string; withEmail: boolean; emailFrom?: string; useExisting: boolean }`
  - `interface ParsedCli { command: Command; options: CliOptions; positionals: string[] }`
  - `parseCliArgs(argv: string[]): ParsedCli`

- [ ] **Step 1: Create the branch and scaffold the package**

```bash
git checkout main && git pull
git checkout -b feat/selfhost-cli
```

`packages/selfhost/package.json`:

```json
{
  "name": "@pancakemaker/selfhost",
  "version": "0.0.1",
  "private": true,
  "type": "module",
  "scripts": {
    "build": "tsc",
    "test": "vitest run"
  },
  "dependencies": {
    "@pancakemaker/shared": "*"
  },
  "devDependencies": {
    "@types/node": "^22.10.0",
    "typescript": "^5.7.0",
    "vitest": "^3.0.0"
  }
}
```

`packages/selfhost/tsconfig.json`:

```json
{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": {
    "outDir": "./dist",
    "rootDir": "./src",
    "types": ["node"],
    "lib": ["ES2022"]
  },
  "include": ["src"],
  "exclude": ["src/**/*.test.ts", "src/test-fakes.ts"],
  "references": [{ "path": "../shared" }]
}
```

`packages/selfhost/vitest.config.ts`:

```ts
import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    globals: true,
  },
})
```

Root `package.json` scripts. Add these three next to the existing ones:

```json
    "setup": "turbo run build --filter=@pancakemaker/selfhost --output-logs=errors-only && node packages/selfhost/dist/cli.js setup",
    "doctor": "turbo run build --filter=@pancakemaker/selfhost --output-logs=errors-only && node packages/selfhost/dist/cli.js doctor",
    "sign-in-link": "turbo run build --filter=@pancakemaker/selfhost --output-logs=errors-only && node packages/selfhost/dist/cli.js sign-in-link"
```

Append to `.gitignore`:

```
# Self-hosting settings
.selfhost.json
workers/api/wrangler.selfhost.jsonc
```

Run: `PATH=/opt/homebrew/opt/node@22/bin:$PATH npm install`
Expected: `package-lock.json` gains the new workspace and `@types/node@22`.

- [ ] **Step 2: Write the failing tests**

`packages/selfhost/src/args.test.ts`:

```ts
import { describe, it, expect } from 'vitest'
import { parseCliArgs } from './args.js'
import { UsageError } from './errors.js'

describe('parseCliArgs', () => {
  it('reads setup flags', () => {
    // #when
    const parsed = parseCliArgs([
      'setup',
      '--yes',
      '--email',
      'you@example.com',
      '--account-id',
      'acc-1',
      '--use-existing',
    ])

    // #then
    expect(parsed).toEqual({
      command: 'setup',
      positionals: [],
      options: {
        yes: true,
        email: 'you@example.com',
        accountId: 'acc-1',
        withEmail: false,
        useExisting: true,
      },
    })
  })

  it('keeps only the origin of --app-url', () => {
    // #when
    const parsed = parseCliArgs(['setup', '--app-url', 'https://money.example.com/some/path'])

    // #then
    expect(parsed.options.appUrl).toBe('https://money.example.com')
  })

  it('rejects an --app-url that isn’t https', () => {
    expect(() => parseCliArgs(['setup', '--app-url', 'http://money.example.com'])).toThrow(
      '--app-url must start with https://',
    )
  })

  it('rejects a worker name Cloudflare won’t accept', () => {
    expect(() => parseCliArgs(['setup', '--worker-name', 'My Worker'])).toThrow('--worker-name')
  })

  it('rejects an unknown command', () => {
    expect(() => parseCliArgs(['deploy'])).toThrow('Unknown command')
  })

  it('rejects an unknown flag', () => {
    expect(() => parseCliArgs(['setup', '--colour'])).toThrow(UsageError)
  })

  it('reads the email for sign-in-link', () => {
    // #when
    const parsed = parseCliArgs(['sign-in-link', 'you@example.com'])

    // #then
    expect(parsed.positionals).toEqual(['you@example.com'])
  })
})
```

- [ ] **Step 3: Run the tests to see them fail**

Run: `cd packages/selfhost && PATH=/opt/homebrew/opt/node@22/bin:$PATH npx vitest run src/args.test.ts`
Expected: FAIL, cannot resolve `./args.js`.

- [ ] **Step 4: Implement**

`packages/selfhost/src/errors.ts`:

```ts
export class CliError extends Error {
  constructor(
    message: string,
    readonly hint?: string,
  ) {
    super(message)
    this.name = 'CliError'
  }
}

export class UsageError extends CliError {
  constructor(message: string) {
    super(message)
    this.name = 'UsageError'
  }
}

export class MissingInputError extends CliError {
  constructor(what: string, how: string) {
    super(`Missing ${what}. ${how}`)
    this.name = 'MissingInputError'
  }
}
```

`packages/selfhost/src/args.ts`:

```ts
import { parseArgs } from 'node:util'
import { UsageError } from './errors.js'

export type Command = 'setup' | 'doctor' | 'sign-in-link'

export interface CliOptions {
  email?: string
  yes: boolean
  accountId?: string
  workerName?: string
  databaseName?: string
  pagesProject?: string
  appUrl?: string
  apiUrl?: string
  withEmail: boolean
  emailFrom?: string
  useExisting: boolean
}

export interface ParsedCli {
  command: Command
  options: CliOptions
  positionals: string[]
}

const COMMANDS: readonly Command[] = ['setup', 'doctor', 'sign-in-link']
const RESOURCE_NAME = /^[a-z0-9][a-z0-9-]{0,57}$/

function parseUrlFlag(value: string | undefined, flag: string): string | undefined {
  if (value === undefined) return undefined
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new UsageError(`${flag} must be a full address like https://money.example.com`)
  }
  if (url.protocol !== 'https:') {
    throw new UsageError(`${flag} must start with https://`)
  }
  return url.origin
}

function parseNameFlag(value: string | undefined, flag: string): string | undefined {
  if (value === undefined) return undefined
  if (!RESOURCE_NAME.test(value)) {
    throw new UsageError(
      `${flag} must use lowercase letters, numbers and dashes, and start with a letter or number.`,
    )
  }
  return value
}

function readArgs(argv: string[]) {
  try {
    return parseArgs({
      args: argv,
      allowPositionals: true,
      strict: true,
      options: {
        email: { type: 'string' },
        yes: { type: 'boolean', default: false },
        'account-id': { type: 'string' },
        'worker-name': { type: 'string' },
        'database-name': { type: 'string' },
        'pages-project': { type: 'string' },
        'app-url': { type: 'string' },
        'api-url': { type: 'string' },
        'with-email': { type: 'boolean', default: false },
        'email-from': { type: 'string' },
        'use-existing': { type: 'boolean', default: false },
      },
    })
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error))
  }
}

export function parseCliArgs(argv: string[]): ParsedCli {
  const { values, positionals } = readArgs(argv)
  const [command, ...rest] = positionals
  if (!COMMANDS.includes(command as Command)) {
    throw new UsageError(`Unknown command "${command ?? ''}". Use one of: ${COMMANDS.join(', ')}.`)
  }

  return {
    command: command as Command,
    positionals: rest,
    options: {
      email: values.email,
      yes: values.yes ?? false,
      accountId: values['account-id'],
      workerName: parseNameFlag(values['worker-name'], '--worker-name'),
      databaseName: parseNameFlag(values['database-name'], '--database-name'),
      pagesProject: parseNameFlag(values['pages-project'], '--pages-project'),
      appUrl: parseUrlFlag(values['app-url'], '--app-url'),
      apiUrl: parseUrlFlag(values['api-url'], '--api-url'),
      withEmail: values['with-email'] ?? false,
      emailFrom: values['email-from'],
      useExisting: values['use-existing'] ?? false,
    },
  }
}
```

- [ ] **Step 5: Run the tests to see them pass**

Run: `cd packages/selfhost && PATH=/opt/homebrew/opt/node@22/bin:$PATH npx vitest run src/args.test.ts`
Expected: PASS, 7 tests.

- [ ] **Step 6: Commit**

```bash
git add packages/selfhost package.json package-lock.json .gitignore
git commit -m "$(cat <<'EOF'
feat: scaffold the self-host CLI with argument parsing

Every setup question has a flag so AI agents, which can't answer prompts,
can run a complete install.

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
EOF
)"
```

### Task 9: Paths, saved settings and the generated Worker config

**Files:**

- Create: `packages/selfhost/src/paths.ts`
- Create: `packages/selfhost/src/state.ts`
- Create: `packages/selfhost/src/state.test.ts`
- Create: `packages/selfhost/src/config.ts`
- Create: `packages/selfhost/src/config.test.ts`

**Interfaces:**

- Consumes: `CliError`, `CliOptions` (Task 8).
- Produces:
  - `interface RepoPaths { root: string; workerDir: string; webDir: string; webDist: string; stateFile: string; workerConfigFile: string; wranglerToml: string }` and `repoPaths(root: string): RepoPaths`
  - `interface SelfhostState { version: 1; accountId: string; workerName: string; databaseName: string; databaseId: string; pagesProject: string; appUrl: string; apiUrl?: string; emailEnabled: boolean; emailFrom?: string }`
  - `interface ResourceNames { workerName: string; databaseName: string; pagesProject: string }`
  - `DEFAULT_NAMES: ResourceNames`
  - `parseState(text: string): SelfhostState`
  - `resolveNames(saved: SelfhostState | null, options: Pick<CliOptions, 'workerName' | 'databaseName' | 'pagesProject'>): ResourceNames`
  - `loadStateFile(path: string): Promise<SelfhostState | null>` and `saveStateFile(path: string, state: SelfhostState): Promise<void>`
  - `readCompatibilityDate(wranglerToml: string): string`
  - `type WorkerConfigInput = Pick<SelfhostState, 'workerName' | 'databaseName' | 'databaseId' | 'appUrl' | 'emailEnabled' | 'emailFrom'>` and `renderWorkerConfig(input: WorkerConfigInput, compatibilityDate: string): string`

- [ ] **Step 1: Write the failing tests**

`packages/selfhost/src/state.test.ts`:

```ts
import { describe, it, expect } from 'vitest'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  DEFAULT_NAMES,
  loadStateFile,
  parseState,
  resolveNames,
  saveStateFile,
  type SelfhostState,
} from './state.js'

const STATE: SelfhostState = {
  version: 1,
  accountId: 'acc-1',
  workerName: 'pancakemaker-api',
  databaseName: 'pancakemaker',
  databaseId: 'uuid-1',
  pagesProject: 'pancakemaker',
  appUrl: 'https://pancakemaker-abc.pages.dev',
  apiUrl: 'https://pancakemaker-api.me.workers.dev',
  emailEnabled: false,
}

describe('parseState', () => {
  it('reads a saved install', () => {
    expect(parseState(JSON.stringify(STATE))).toEqual(STATE)
  })

  it('explains that a damaged file isn’t valid JSON', () => {
    expect(() => parseState('{"version": 1,')).toThrow('.selfhost.json isn’t valid')
  })

  it('names the field that’s missing', () => {
    const { databaseId: _removed, ...withoutId } = STATE
    expect(() => parseState(JSON.stringify(withoutId))).toThrow('databaseId')
  })
})

describe('state files', () => {
  it('returns null when setup hasn’t run', async () => {
    // #given
    const dir = await mkdtemp(join(tmpdir(), 'selfhost-'))

    // #when
    const state = await loadStateFile(join(dir, '.selfhost.json'))

    // #then
    expect(state).toBeNull()
  })

  it('reads back what it saved', async () => {
    // #given
    const path = join(await mkdtemp(join(tmpdir(), 'selfhost-')), '.selfhost.json')
    await saveStateFile(path, STATE)

    // #when
    const state = await loadStateFile(path)

    // #then
    expect(state).toEqual(STATE)
  })
})

describe('resolveNames', () => {
  it('uses the defaults on a first install', () => {
    expect(resolveNames(null, {})).toEqual(DEFAULT_NAMES)
  })

  it('keeps saved names when no flags are given', () => {
    expect(resolveNames({ ...STATE, workerName: 'ledger-api' }, {}).workerName).toBe('ledger-api')
  })

  it('lets flags override saved names', () => {
    expect(resolveNames(STATE, { databaseName: 'ledger' }).databaseName).toBe('ledger')
  })
})
```

`packages/selfhost/src/config.test.ts`:

```ts
import { describe, it, expect } from 'vitest'
import { readCompatibilityDate, renderWorkerConfig, type WorkerConfigInput } from './config.js'

const INPUT: WorkerConfigInput = {
  workerName: 'pancakemaker-api',
  databaseName: 'pancakemaker',
  databaseId: 'uuid-1',
  appUrl: 'https://pancakemaker-abc.pages.dev',
  emailEnabled: false,
}

function parseConfig(text: string): unknown {
  return JSON.parse(text.slice(text.indexOf('\n') + 1))
}

describe('readCompatibilityDate', () => {
  it('reads the date from wrangler.toml', () => {
    // #given
    const toml =
      'name = "pancakemaker-api"\nmain = "src/index.ts"\ncompatibility_date = "2025-02-01"\n'

    // #then
    expect(readCompatibilityDate(toml)).toBe('2025-02-01')
  })

  it('explains when the date is missing', () => {
    expect(() => readCompatibilityDate('name = "x"\n')).toThrow('compatibility_date')
  })
})

describe('renderWorkerConfig', () => {
  it('writes a Worker config for workers.dev with the database binding', () => {
    expect(parseConfig(renderWorkerConfig(INPUT, '2025-02-01'))).toEqual({
      name: 'pancakemaker-api',
      main: 'src/index.ts',
      compatibility_date: '2025-02-01',
      workers_dev: true,
      vars: { ENVIRONMENT: 'production', APP_URL: 'https://pancakemaker-abc.pages.dev' },
      d1_databases: [
        {
          binding: 'DB',
          database_name: 'pancakemaker',
          database_id: 'uuid-1',
          migrations_dir: 'migrations',
        },
      ],
    })
  })

  it('adds the sender only when email is on', () => {
    // #given
    const input = { ...INPUT, emailEnabled: true, emailFrom: 'Ledger <signin@example.org>' }

    // #when
    const config = parseConfig(renderWorkerConfig(input, '2025-02-01')) as {
      vars: Record<string, string>
    }

    // #then
    expect(config.vars.EMAIL_FROM).toBe('Ledger <signin@example.org>')
  })
})
```

- [ ] **Step 2: Run the tests to see them fail**

Run: `cd packages/selfhost && PATH=/opt/homebrew/opt/node@22/bin:$PATH npx vitest run src/state.test.ts src/config.test.ts`
Expected: FAIL, cannot resolve the modules.

- [ ] **Step 3: Implement**

`packages/selfhost/src/paths.ts`:

```ts
import { join } from 'node:path'

export interface RepoPaths {
  root: string
  workerDir: string
  webDir: string
  webDist: string
  stateFile: string
  workerConfigFile: string
  wranglerToml: string
}

export function repoPaths(root: string): RepoPaths {
  const workerDir = join(root, 'workers', 'api')
  const webDir = join(root, 'apps', 'web')
  return {
    root,
    workerDir,
    webDir,
    webDist: join(webDir, 'dist'),
    stateFile: join(root, '.selfhost.json'),
    workerConfigFile: join(workerDir, 'wrangler.selfhost.jsonc'),
    wranglerToml: join(workerDir, 'wrangler.toml'),
  }
}
```

`packages/selfhost/src/state.ts`:

```ts
import { readFile, writeFile } from 'node:fs/promises'
import type { CliOptions } from './args.js'
import { CliError } from './errors.js'

export interface SelfhostState {
  version: 1
  accountId: string
  workerName: string
  databaseName: string
  databaseId: string
  pagesProject: string
  appUrl: string
  apiUrl?: string
  emailEnabled: boolean
  emailFrom?: string
}

export interface ResourceNames {
  workerName: string
  databaseName: string
  pagesProject: string
}

export const DEFAULT_NAMES: ResourceNames = {
  workerName: 'pancakemaker-api',
  databaseName: 'pancakemaker',
  pagesProject: 'pancakemaker',
}

function invalidState(reason: string): CliError {
  return new CliError(
    `.selfhost.json isn’t valid: ${reason}.`,
    'Fix it or delete it, then run npm run setup -- --use-existing.',
  )
}

function requireString(record: Record<string, unknown>, key: string): string {
  const value = record[key]
  if (typeof value !== 'string' || value === '') {
    throw invalidState(`${key} is missing`)
  }
  return value
}

function optionalString(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key]
  return typeof value === 'string' && value !== '' ? value : undefined
}

export function parseState(text: string): SelfhostState {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    throw invalidState('it isn’t valid JSON')
  }
  if (typeof raw !== 'object' || raw === null) {
    throw invalidState('it isn’t a JSON object')
  }
  const record = raw as Record<string, unknown>
  if (record.version !== 1) {
    throw invalidState(`version ${String(record.version)} isn’t supported`)
  }
  return {
    version: 1,
    accountId: requireString(record, 'accountId'),
    workerName: requireString(record, 'workerName'),
    databaseName: requireString(record, 'databaseName'),
    databaseId: requireString(record, 'databaseId'),
    pagesProject: requireString(record, 'pagesProject'),
    appUrl: requireString(record, 'appUrl'),
    apiUrl: optionalString(record, 'apiUrl'),
    emailEnabled: record.emailEnabled === true,
    emailFrom: optionalString(record, 'emailFrom'),
  }
}

export function resolveNames(
  saved: SelfhostState | null,
  options: Pick<CliOptions, 'workerName' | 'databaseName' | 'pagesProject'>,
): ResourceNames {
  return {
    workerName: options.workerName ?? saved?.workerName ?? DEFAULT_NAMES.workerName,
    databaseName: options.databaseName ?? saved?.databaseName ?? DEFAULT_NAMES.databaseName,
    pagesProject: options.pagesProject ?? saved?.pagesProject ?? DEFAULT_NAMES.pagesProject,
  }
}

export async function loadStateFile(path: string): Promise<SelfhostState | null> {
  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
  return parseState(text)
}

export async function saveStateFile(path: string, state: SelfhostState): Promise<void> {
  await writeFile(path, `${JSON.stringify(state, null, 2)}\n`)
}
```

`packages/selfhost/src/config.ts`:

```ts
import { CliError } from './errors.js'
import type { SelfhostState } from './state.js'

export type WorkerConfigInput = Pick<
  SelfhostState,
  'workerName' | 'databaseName' | 'databaseId' | 'appUrl' | 'emailEnabled' | 'emailFrom'
>

export function readCompatibilityDate(wranglerToml: string): string {
  const match = wranglerToml.match(/^compatibility_date\s*=\s*"(\d{4}-\d{2}-\d{2})"/m)
  if (!match) {
    throw new CliError('Couldn’t find compatibility_date in workers/api/wrangler.toml.')
  }
  return match[1]
}

export function renderWorkerConfig(input: WorkerConfigInput, compatibilityDate: string): string {
  const vars: Record<string, string> = { ENVIRONMENT: 'production', APP_URL: input.appUrl }
  if (input.emailEnabled && input.emailFrom) {
    vars.EMAIL_FROM = input.emailFrom
  }
  const config = {
    name: input.workerName,
    main: 'src/index.ts',
    compatibility_date: compatibilityDate,
    workers_dev: true,
    vars,
    d1_databases: [
      {
        binding: 'DB',
        database_name: input.databaseName,
        database_id: input.databaseId,
        migrations_dir: 'migrations',
      },
    ],
  }
  return `// Generated by npm run setup from .selfhost.json. Change settings with setup flags.\n${JSON.stringify(config, null, 2)}\n`
}
```

- [ ] **Step 4: Run the tests to see them pass**

Run: `cd packages/selfhost && PATH=/opt/homebrew/opt/node@22/bin:$PATH npx vitest run src/state.test.ts src/config.test.ts`
Expected: PASS, 12 tests.

- [ ] **Step 5: Commit**

```bash
git add packages/selfhost/src
git commit -m "$(cat <<'EOF'
feat: keep self-host settings in gitignored files

Settings live in .selfhost.json and a generated wrangler config, so the
production wrangler.toml stays untouched and git pull never conflicts.

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
EOF
)"
```

### Task 10: Running wrangler

**Files:**

- Create: `packages/selfhost/src/process.ts`
- Create: `packages/selfhost/src/wrangler.ts`
- Create: `packages/selfhost/src/wrangler.test.ts`

**Interfaces:**

- Consumes: `CliError` (Task 8), `RepoPaths`, `repoPaths` (Task 9).
- Produces:
  - `interface RunOptions { cwd: string; env?: Record<string, string>; input?: string; interactive?: boolean }`
  - `interface RunResult { code: number; stdout: string; stderr: string }`
  - `type CommandRunner = (command: string, args: string[], options: RunOptions) => Promise<RunResult>`
  - `runCommand: CommandRunner` and `npmCommand(args: string[]): { command: string; args: string[] }`
  - `interface CloudflareAccount { id: string; name: string }`, `interface WhoamiResult { loggedIn: boolean; accounts: CloudflareAccount[] }`, `interface D1DatabaseInfo { uuid: string; name: string }`, `interface PagesProject { name: string; domains: string[] }`
  - `interface Wrangler` with methods `useAccount(accountId: string): void`, `whoami(): Promise<WhoamiResult>`, `login(): Promise<void>`, `listD1(): Promise<D1DatabaseInfo[]>`, `createD1(name: string): Promise<void>`, `listPagesProjects(): Promise<PagesProject[]>`, `createPagesProject(name: string): Promise<void>`, `workerExists(workerName: string): Promise<boolean>`, `applyMigrations(databaseName: string): Promise<void>`, `hasPendingMigrations(databaseName: string): Promise<boolean>`, `deployWorker(): Promise<string | null>`, `listSecrets(workerName: string): Promise<string[]>`, `putSecret(workerName: string, name: string, value: string): Promise<void>`, `deployPages(projectName: string, directory: string): Promise<void>` and `executeSql(databaseName: string, sql: string): Promise<void>`
  - `createWrangler(options: { run: CommandRunner; nodePath: string; wranglerBin: string; paths: RepoPaths }): Wrangler`
  - `resolveWranglerBin(workerDir: string): string`
  - Parsers: `parseWhoami`, `parseD1List`, `parsePagesProjects`, `parseSecretNames`, `parseWorkersDevUrl`, `reportsPendingMigrations`

- [ ] **Step 1: Write the failing tests**

`packages/selfhost/src/wrangler.test.ts`:

```ts
import { describe, it, expect } from 'vitest'
import { repoPaths } from './paths.js'
import type { CommandRunner, RunOptions, RunResult } from './process.js'
import {
  createWrangler,
  parseD1List,
  parsePagesProjects,
  parseSecretNames,
  parseWhoami,
  parseWorkersDevUrl,
  reportsPendingMigrations,
} from './wrangler.js'

const PATHS = repoPaths('/repo')
const BIN = '/repo/node_modules/wrangler/bin/wrangler.js'

function recordingRunner(result: Partial<RunResult> = {}) {
  const calls: { command: string; args: string[]; options: RunOptions }[] = []
  const run: CommandRunner = async (command, args, options) => {
    calls.push({ command, args, options })
    return { code: 0, stdout: '', stderr: '', ...result }
  }
  return { run, calls }
}

function wranglerWith(result: Partial<RunResult> = {}) {
  const { run, calls } = recordingRunner(result)
  return {
    wrangler: createWrangler({ run, nodePath: '/node', wranglerBin: BIN, paths: PATHS }),
    calls,
  }
}

describe('wrangler output parsers', () => {
  it('reads the login and its accounts', () => {
    // #given
    const stdout = JSON.stringify({
      loggedIn: true,
      email: 'you@example.com',
      accounts: [{ id: 'acc-1', name: 'Personal', type: 'standard' }],
    })

    // #then
    expect(parseWhoami(stdout)).toEqual({
      loggedIn: true,
      accounts: [{ id: 'acc-1', name: 'Personal' }],
    })
  })

  it('reads D1 databases', () => {
    // #given
    const stdout = JSON.stringify([{ uuid: 'uuid-1', name: 'pancakemaker', num_tables: 9 }])

    // #then
    expect(parseD1List(stdout)).toEqual([{ uuid: 'uuid-1', name: 'pancakemaker' }])
  })

  it('splits a Pages project’s domains', () => {
    // #given
    const stdout = JSON.stringify([
      {
        'Project Name': 'pancakemaker',
        'Project Domains': 'pancakemaker-abc.pages.dev, money.example.com',
      },
    ])

    // #then
    expect(parsePagesProjects(stdout)).toEqual([
      { name: 'pancakemaker', domains: ['pancakemaker-abc.pages.dev', 'money.example.com'] },
    ])
  })

  it('reads secret names', () => {
    expect(parseSecretNames('[{"name":"JWT_SECRET","type":"secret_text"}]')).toEqual(['JWT_SECRET'])
  })

  it('finds the workers.dev address in deploy output', () => {
    // #given
    const stdout =
      'Uploaded pancakemaker-api (2.1 sec)\n  https://pancakemaker-api.me.workers.dev\nCurrent Version ID: 1'

    // #then
    expect(parseWorkersDevUrl(stdout)).toBe('https://pancakemaker-api.me.workers.dev')
  })

  it('returns null when deploy output has no workers.dev address', () => {
    expect(parseWorkersDevUrl('Uploaded pancakemaker-api')).toBeNull()
  })

  it('sees no pending migrations in wrangler’s all-clear message', () => {
    expect(reportsPendingMigrations('✅ No migrations to apply!')).toBe(false)
  })

  it('explains output it can’t read', () => {
    expect(() => parseD1List('Something went wrong')).toThrow('Could not read D1 databases')
  })
})

describe('createWrangler', () => {
  it('runs database commands in the Worker folder with the generated config', async () => {
    // #given
    const { wrangler, calls } = wranglerWith()

    // #when
    await wrangler.applyMigrations('pancakemaker')

    // #then
    expect({ command: calls[0].command, args: calls[0].args, cwd: calls[0].options.cwd }).toEqual({
      command: '/node',
      args: [
        BIN,
        'd1',
        'migrations',
        'apply',
        'pancakemaker',
        '--remote',
        '--config',
        PATHS.workerConfigFile,
      ],
      cwd: PATHS.workerDir,
    })
  })

  it('runs account commands in the web folder without a config', async () => {
    // #given
    const { wrangler, calls } = wranglerWith({ stdout: '[]' })

    // #when
    await wrangler.listD1()

    // #then
    expect({ args: calls[0].args, cwd: calls[0].options.cwd }).toEqual({
      args: [BIN, 'd1', 'list', '--json'],
      cwd: PATHS.webDir,
    })
  })

  it('sends the chosen account with every command', async () => {
    // #given
    const { wrangler, calls } = wranglerWith({ stdout: '[]' })
    wrangler.useAccount('acc-9')

    // #when
    await wrangler.listD1()

    // #then
    expect(calls[0].options.env).toEqual({ CLOUDFLARE_ACCOUNT_ID: 'acc-9' })
  })

  it('passes secret values through stdin, not arguments', async () => {
    // #given
    const { wrangler, calls } = wranglerWith()

    // #when
    await wrangler.putSecret('pancakemaker-api', 'JWT_SECRET', 'super-secret-value')

    // #then
    expect({
      inArgs: calls[0].args.includes('super-secret-value'),
      input: calls[0].options.input,
    }).toEqual({
      inArgs: false,
      input: 'super-secret-value',
    })
  })

  it('keeps the secret value out of the error when storing it fails', async () => {
    // #given
    const { wrangler } = wranglerWith({ code: 1, stderr: 'Authentication error' })

    // #when
    const error = await wrangler
      .putSecret('pancakemaker-api', 'RESEND_API_KEY', 're_super_secret')
      .catch((caught: unknown) => caught as Error & { hint?: string })

    // #then
    expect(`${error.message} ${error.hint}`).not.toContain('re_super_secret')
  })

  it('treats a failed whoami as logged out', async () => {
    // #given
    const { wrangler } = wranglerWith({ code: 1, stderr: 'Not logged in' })

    // #then
    expect(await wrangler.whoami()).toEqual({ loggedIn: false, accounts: [] })
  })

  it('reports a Worker as missing when listing its secrets fails', async () => {
    // #given
    const { wrangler } = wranglerWith({ code: 1, stderr: 'Worker not found' })

    // #then
    expect(await wrangler.workerExists('pancakemaker-api')).toBe(false)
  })
})
```

- [ ] **Step 2: Run the tests to see them fail**

Run: `cd packages/selfhost && PATH=/opt/homebrew/opt/node@22/bin:$PATH npx vitest run src/wrangler.test.ts`
Expected: FAIL, cannot resolve the modules.

- [ ] **Step 3: Implement**

`packages/selfhost/src/process.ts`:

```ts
import { spawn } from 'node:child_process'
import { CliError } from './errors.js'

export interface RunOptions {
  cwd: string
  env?: Record<string, string>
  input?: string
  interactive?: boolean
}

export interface RunResult {
  code: number
  stdout: string
  stderr: string
}

export type CommandRunner = (
  command: string,
  args: string[],
  options: RunOptions,
) => Promise<RunResult>

export const runCommand: CommandRunner = (command, args, options) =>
  new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: { ...process.env, ...options.env },
      stdio: [
        options.interactive ? 'inherit' : 'pipe',
        'pipe',
        options.interactive ? 'inherit' : 'pipe',
      ],
    })
    let stdout = ''
    let stderr = ''
    child.stdout?.on('data', (chunk: Buffer) => {
      const text = chunk.toString()
      stdout += text
      if (options.interactive) process.stdout.write(text)
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString()
    })
    child.on('error', reject)
    child.on('close', (code) => resolve({ code: code ?? 1, stdout, stderr }))
    if (!options.interactive) {
      child.stdin?.end(options.input ?? '')
    }
  })

export function npmCommand(args: string[]): { command: string; args: string[] } {
  const npmCli = process.env.npm_execpath
  if (!npmCli) {
    throw new CliError('Run this through npm, for example: npm run setup')
  }
  return { command: process.execPath, args: [npmCli, ...args] }
}
```

`packages/selfhost/src/wrangler.ts`:

```ts
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { CliError } from './errors.js'
import type { RepoPaths } from './paths.js'
import type { CommandRunner, RunResult } from './process.js'

export interface CloudflareAccount {
  id: string
  name: string
}

export interface WhoamiResult {
  loggedIn: boolean
  accounts: CloudflareAccount[]
}

export interface D1DatabaseInfo {
  uuid: string
  name: string
}

export interface PagesProject {
  name: string
  domains: string[]
}

export interface Wrangler {
  useAccount(accountId: string): void
  whoami(): Promise<WhoamiResult>
  login(): Promise<void>
  listD1(): Promise<D1DatabaseInfo[]>
  createD1(name: string): Promise<void>
  listPagesProjects(): Promise<PagesProject[]>
  createPagesProject(name: string): Promise<void>
  workerExists(workerName: string): Promise<boolean>
  applyMigrations(databaseName: string): Promise<void>
  hasPendingMigrations(databaseName: string): Promise<boolean>
  deployWorker(): Promise<string | null>
  listSecrets(workerName: string): Promise<string[]>
  putSecret(workerName: string, name: string, value: string): Promise<void>
  deployPages(projectName: string, directory: string): Promise<void>
  executeSql(databaseName: string, sql: string): Promise<void>
}

export interface CreateWranglerOptions {
  run: CommandRunner
  nodePath: string
  wranglerBin: string
  paths: RepoPaths
}

type Scope = 'worker' | 'account'

interface ExecExtras {
  input?: string
  interactive?: boolean
}

const ERROR_TAIL_LINES = 15

function tail(text: string): string {
  return text.trim().split('\n').slice(-ERROR_TAIL_LINES).join('\n')
}

function parseJson(stdout: string, what: string): unknown {
  const start = stdout.search(/[[{]/)
  try {
    if (start === -1) throw new Error('no JSON in the output')
    return JSON.parse(stdout.slice(start))
  } catch (error) {
    throw new CliError(
      `Could not read ${what} from wrangler’s output (${error instanceof Error ? error.message : String(error)}).`,
    )
  }
}

export function parseWhoami(stdout: string): WhoamiResult {
  const raw = parseJson(stdout, 'your Cloudflare login') as {
    loggedIn?: boolean
    accounts?: { id: string; name: string }[]
  }
  return {
    loggedIn: raw.loggedIn === true,
    accounts: (raw.accounts ?? []).map(({ id, name }) => ({ id, name })),
  }
}

export function parseD1List(stdout: string): D1DatabaseInfo[] {
  const raw = parseJson(stdout, 'D1 databases') as { uuid: string; name: string }[]
  return raw.map(({ uuid, name }) => ({ uuid, name }))
}

export function parsePagesProjects(stdout: string): PagesProject[] {
  const raw = parseJson(stdout, 'Pages projects') as Record<string, string>[]
  return raw.map((project) => ({
    name: project['Project Name'],
    domains: (project['Project Domains'] ?? '')
      .split(',')
      .map((domain) => domain.trim())
      .filter(Boolean),
  }))
}

export function parseSecretNames(stdout: string): string[] {
  return (parseJson(stdout, 'Worker secrets') as { name: string }[]).map((secret) => secret.name)
}

export function parseWorkersDevUrl(stdout: string): string | null {
  return stdout.match(/https:\/\/[a-z0-9.-]+\.workers\.dev/i)?.[0] ?? null
}

export function reportsPendingMigrations(stdout: string): boolean {
  return !stdout.includes('No migrations to apply')
}

export function resolveWranglerBin(workerDir: string): string {
  try {
    return createRequire(join(workerDir, 'package.json')).resolve('wrangler/bin/wrangler.js')
  } catch {
    throw new CliError('Couldn’t find wrangler. Run npm install first.')
  }
}

export function createWrangler(options: CreateWranglerOptions): Wrangler {
  let accountId: string | undefined

  function exec(args: string[], scope: Scope, extras: ExecExtras = {}): Promise<RunResult> {
    const inWorker = scope === 'worker'
    const configArgs = inWorker ? ['--config', options.paths.workerConfigFile] : []
    return options.run(options.nodePath, [options.wranglerBin, ...args, ...configArgs], {
      cwd: inWorker ? options.paths.workerDir : options.paths.webDir,
      env: accountId ? { CLOUDFLARE_ACCOUNT_ID: accountId } : {},
      ...extras,
    })
  }

  async function wrangler(args: string[], scope: Scope, extras: ExecExtras = {}): Promise<string> {
    const result = await exec(args, scope, extras)
    if (result.code !== 0) {
      throw new CliError(
        `wrangler ${args.slice(0, 3).join(' ')} failed.`,
        tail(result.stderr || result.stdout),
      )
    }
    return result.stdout
  }

  return {
    useAccount(id) {
      accountId = id
    },
    async whoami() {
      const result = await exec(['whoami', '--json'], 'account')
      return result.code === 0 ? parseWhoami(result.stdout) : { loggedIn: false, accounts: [] }
    },
    async login() {
      await wrangler(['login'], 'account', { interactive: true })
    },
    async listD1() {
      return parseD1List(await wrangler(['d1', 'list', '--json'], 'account'))
    },
    async createD1(name) {
      await wrangler(['d1', 'create', name], 'account')
    },
    async listPagesProjects() {
      return parsePagesProjects(await wrangler(['pages', 'project', 'list', '--json'], 'account'))
    },
    async createPagesProject(name) {
      await wrangler(['pages', 'project', 'create', name, '--production-branch', 'main'], 'account')
    },
    async workerExists(workerName) {
      const result = await exec(
        ['secret', 'list', '--name', workerName, '--format', 'json'],
        'account',
      )
      return result.code === 0
    },
    async applyMigrations(databaseName) {
      await wrangler(['d1', 'migrations', 'apply', databaseName, '--remote'], 'worker')
    },
    async hasPendingMigrations(databaseName) {
      return reportsPendingMigrations(
        await wrangler(['d1', 'migrations', 'list', databaseName, '--remote'], 'worker'),
      )
    },
    async deployWorker() {
      return parseWorkersDevUrl(await wrangler(['deploy'], 'worker', { interactive: true }))
    },
    async listSecrets(workerName) {
      return parseSecretNames(
        await wrangler(['secret', 'list', '--name', workerName, '--format', 'json'], 'account'),
      )
    },
    async putSecret(workerName, name, value) {
      await wrangler(['secret', 'put', name, '--name', workerName], 'account', { input: value })
    },
    async deployPages(projectName, directory) {
      await wrangler(
        [
          'pages',
          'deploy',
          directory,
          '--project-name',
          projectName,
          '--branch',
          'main',
          '--commit-dirty=true',
        ],
        'account',
      )
    },
    async executeSql(databaseName, sql) {
      await wrangler(
        ['d1', 'execute', databaseName, '--remote', '--yes', '--json', '--command', sql],
        'worker',
      )
    },
  }
}
```

- [ ] **Step 4: Run the tests to see them pass**

Run: `cd packages/selfhost && PATH=/opt/homebrew/opt/node@22/bin:$PATH npx vitest run src/wrangler.test.ts`
Expected: PASS, 15 tests.

- [ ] **Step 5: Commit**

```bash
git add packages/selfhost/src
git commit -m "$(cat <<'EOF'
feat: drive wrangler through a testable interface

Running wrangler's own entry script with Node avoids a shell on every OS,
so SQL and other arguments keep their quoting on Windows too. Account
commands run where no wrangler config can be picked up by mistake.

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
EOF
)"
```

### Task 11: Prompts and sign-in links

**Files:**

- Create: `packages/selfhost/src/prompts.ts`
- Create: `packages/selfhost/src/prompts.test.ts`
- Create: `packages/selfhost/src/sign-in.ts`
- Create: `packages/selfhost/src/sign-in.test.ts`
- Create: `packages/selfhost/src/test-fakes.ts`

**Interfaces:**

- Consumes: `Wrangler` and its types (Task 10), `CliError` (Task 8), `generateAuthCode` and `isValidEmail` from `@pancakemaker/shared` (Task 1).
- Produces:
  - `interface Prompter { readonly interactive: boolean; ask(question: string): Promise<string>; askSecret(question: string): Promise<string>; close(): void }`
  - `createPrompter(input: NodeJS.ReadableStream & { isTTY?: boolean }, output: NodeJS.WritableStream): Prompter`
  - `SIGN_IN_LINK_EXPIRY_MINUTES = 60`
  - `interface SignInLink { email: string; url: string; code: string; expiresAt: string }`
  - `escapeSqlString(value: string): string`
  - `buildSignInInsert(row: { id: string; email: string; token: string; code: string; expiresAt: string; createdAt: string }): string`
  - `createSignInLink(deps: { wrangler: Wrangler; now: () => Date }, input: { databaseName: string; appUrl: string; email: string }): Promise<SignInLink>`
  - `class FakeWrangler implements Wrangler` (test only), used by Tasks 12 and 13

- [ ] **Step 1: Write the test fake**

`packages/selfhost/src/test-fakes.ts`:

```ts
import type {
  CloudflareAccount,
  D1DatabaseInfo,
  PagesProject,
  WhoamiResult,
  Wrangler,
} from './wrangler.js'

export class FakeWrangler implements Wrangler {
  loggedIn = true
  accounts: CloudflareAccount[] = [{ id: 'acc-1', name: 'Personal' }]
  projects: PagesProject[] = []
  databases: D1DatabaseInfo[] = []
  workers = new Set<string>()
  secrets = new Map<string, Set<string>>()
  pendingMigrations = false
  workersDevUrl: string | null = 'https://pancakemaker-api.me.workers.dev'
  executedSql: string[] = []
  calls: string[] = []

  useAccount(accountId: string): void {
    this.calls.push(`useAccount ${accountId}`)
  }

  async whoami(): Promise<WhoamiResult> {
    return { loggedIn: this.loggedIn, accounts: this.accounts }
  }

  async login(): Promise<void> {
    this.calls.push('login')
    this.loggedIn = true
  }

  async listD1(): Promise<D1DatabaseInfo[]> {
    return this.databases
  }

  async createD1(name: string): Promise<void> {
    this.calls.push(`createD1 ${name}`)
    this.databases.push({ name, uuid: `uuid-${name}` })
  }

  async listPagesProjects(): Promise<PagesProject[]> {
    return this.projects
  }

  async createPagesProject(name: string): Promise<void> {
    this.calls.push(`createPagesProject ${name}`)
    this.projects.push({ name, domains: [`${name}-abc.pages.dev`] })
  }

  async workerExists(workerName: string): Promise<boolean> {
    return this.workers.has(workerName)
  }

  async applyMigrations(databaseName: string): Promise<void> {
    this.calls.push(`applyMigrations ${databaseName}`)
    this.pendingMigrations = false
  }

  async hasPendingMigrations(): Promise<boolean> {
    return this.pendingMigrations
  }

  async deployWorker(): Promise<string | null> {
    this.calls.push('deployWorker')
    return this.workersDevUrl
  }

  async listSecrets(workerName: string): Promise<string[]> {
    return [...(this.secrets.get(workerName) ?? [])]
  }

  async putSecret(workerName: string, name: string): Promise<void> {
    this.calls.push(`putSecret ${name}`)
    const names = this.secrets.get(workerName) ?? new Set<string>()
    names.add(name)
    this.secrets.set(workerName, names)
  }

  async deployPages(projectName: string): Promise<void> {
    this.calls.push(`deployPages ${projectName}`)
  }

  async executeSql(databaseName: string, sql: string): Promise<void> {
    this.calls.push(`executeSql ${databaseName}`)
    this.executedSql.push(sql)
  }
}
```

- [ ] **Step 2: Write the failing tests**

`packages/selfhost/src/prompts.test.ts`:

```ts
import { describe, it, expect } from 'vitest'
import { PassThrough } from 'node:stream'
import { createPrompter } from './prompts.js'

describe('createPrompter', () => {
  it('isn’t interactive when input isn’t a terminal', () => {
    expect(createPrompter(new PassThrough(), new PassThrough()).interactive).toBe(false)
  })

  it('refuses to ask when input isn’t a terminal', async () => {
    // #given
    const prompter = createPrompter(new PassThrough(), new PassThrough())

    // #then
    await expect(prompter.ask('Email? ')).rejects.toThrow('interactive terminal')
  })

  it('reads a typed answer without surrounding spaces', async () => {
    // #given
    const input = Object.assign(new PassThrough(), { isTTY: true })
    const prompter = createPrompter(input, new PassThrough())

    // #when
    const answer = prompter.ask('Email? ')
    input.write('  you@example.com  \n')

    // #then
    expect(await answer).toBe('you@example.com')
    prompter.close()
  })
})
```

`packages/selfhost/src/sign-in.test.ts`:

```ts
import { describe, it, expect } from 'vitest'
import { createSignInLink, escapeSqlString } from './sign-in.js'
import { FakeWrangler } from './test-fakes.js'

const NOW = new Date('2026-12-16T12:00:00.000Z')
const INPUT = { databaseName: 'pancakemaker', appUrl: 'https://ledger.example.com' }

function makeLink(wrangler: FakeWrangler, email: string) {
  return createSignInLink({ wrangler, now: () => NOW }, { ...INPUT, email })
}

describe('escapeSqlString', () => {
  it('doubles single quotes', () => {
    expect(escapeSqlString("o'brien")).toBe("'o''brien'")
  })
})

describe('createSignInLink', () => {
  it('returns a link on the app address', async () => {
    // #when
    const link = await makeLink(new FakeWrangler(), 'you@example.com')

    // #then
    expect(link.url.startsWith('https://ledger.example.com/auth/verify?token=')).toBe(true)
  })

  it('stores the email trimmed and lowercased so sign-in matches it', async () => {
    // #given
    const wrangler = new FakeWrangler()

    // #when
    await makeLink(wrangler, '  You@Example.com ')

    // #then
    expect(wrangler.executedSql[0]).toContain("'you@example.com'")
  })

  it('lasts sixty minutes', async () => {
    // #when
    const link = await makeLink(new FakeWrangler(), 'you@example.com')

    // #then
    expect(link.expiresAt).toBe('2026-12-16T13:00:00.000Z')
  })

  it('rejects an invalid email', async () => {
    await expect(makeLink(new FakeWrangler(), 'not-an-email')).rejects.toThrow('not a valid email')
  })

  it('touches nothing when the email is invalid', async () => {
    // #given
    const wrangler = new FakeWrangler()

    // #when
    await makeLink(wrangler, 'not-an-email').catch(() => undefined)

    // #then
    expect(wrangler.executedSql).toEqual([])
  })
})
```

- [ ] **Step 3: Run the tests to see them fail**

Run: `cd packages/selfhost && PATH=/opt/homebrew/opt/node@22/bin:$PATH npx vitest run src/prompts.test.ts src/sign-in.test.ts`
Expected: FAIL, cannot resolve the modules.

- [ ] **Step 4: Implement**

`packages/selfhost/src/prompts.ts`:

```ts
import { createInterface, type Interface } from 'node:readline/promises'
import { Writable } from 'node:stream'

export interface Prompter {
  readonly interactive: boolean
  ask(question: string): Promise<string>
  askSecret(question: string): Promise<string>
  close(): void
}

type PromptInput = NodeJS.ReadableStream & { isTTY?: boolean }

export function createPrompter(input: PromptInput, output: NodeJS.WritableStream): Prompter {
  const interactive = input.isTTY === true
  let lines: Interface | undefined

  function requireInteractive(): void {
    if (!interactive) {
      throw new Error('Tried to prompt without an interactive terminal')
    }
  }

  return {
    interactive,
    async ask(question) {
      requireInteractive()
      lines ??= createInterface({ input, output })
      return (await lines.question(question)).trim()
    },
    async askSecret(question) {
      requireInteractive()
      lines?.close()
      lines = undefined
      output.write(question)
      const muted = new Writable({ write: (_chunk, _encoding, done) => done() })
      const hidden = createInterface({ input, output: muted, terminal: true })
      try {
        return (await hidden.question('')).trim()
      } finally {
        hidden.close()
        output.write('\n')
      }
    },
    close() {
      lines?.close()
    },
  }
}
```

`packages/selfhost/src/sign-in.ts`:

```ts
import { generateAuthCode, isValidEmail } from '@pancakemaker/shared'
import { CliError } from './errors.js'
import type { Wrangler } from './wrangler.js'

export const SIGN_IN_LINK_EXPIRY_MINUTES = 60

export interface SignInLink {
  email: string
  url: string
  code: string
  expiresAt: string
}

interface AuthTokenRow {
  id: string
  email: string
  token: string
  code: string
  expiresAt: string
  createdAt: string
}

export function escapeSqlString(value: string): string {
  return `'${value.replaceAll("'", "''")}'`
}

export function buildSignInInsert(row: AuthTokenRow): string {
  const values = [row.id, row.email, row.token, row.code, row.expiresAt, row.createdAt]
    .map(escapeSqlString)
    .join(', ')
  return `INSERT INTO auth_tokens (id, email, token, code, expires_at, created_at) VALUES (${values});`
}

export async function createSignInLink(
  deps: { wrangler: Wrangler; now: () => Date },
  input: { databaseName: string; appUrl: string; email: string },
): Promise<SignInLink> {
  const email = input.email.trim().toLowerCase()
  if (!isValidEmail(email)) {
    throw new CliError(`"${input.email}" is not a valid email address.`)
  }

  const token = crypto.randomUUID()
  const code = generateAuthCode()
  const createdAt = deps.now()
  const expiresAt = new Date(
    createdAt.getTime() + SIGN_IN_LINK_EXPIRY_MINUTES * 60_000,
  ).toISOString()

  await deps.wrangler.executeSql(
    input.databaseName,
    buildSignInInsert({
      id: crypto.randomUUID(),
      email,
      token,
      code,
      expiresAt,
      createdAt: createdAt.toISOString(),
    }),
  )

  return { email, url: `${input.appUrl}/auth/verify?token=${token}`, code, expiresAt }
}
```

- [ ] **Step 5: Run the tests to see them pass**

Run: `cd packages/selfhost && PATH=/opt/homebrew/opt/node@22/bin:$PATH npx vitest run src/prompts.test.ts src/sign-in.test.ts`
Expected: PASS, 9 tests.

- [ ] **Step 6: Commit**

```bash
git add packages/selfhost/src
git commit -m "$(cat <<'EOF'
feat: create sign-in links from the command line

Without email, the first device and each family member need a way in.
sign-in-link writes a 60-minute code straight into D1.

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
EOF
)"
```

### Task 12: The setup command

**Files:**

- Create: `packages/selfhost/src/setup.ts`
- Create: `packages/selfhost/src/setup.test.ts`
- Modify: `packages/selfhost/src/test-fakes.ts`

**Interfaces:**

- Consumes: everything from Tasks 8–11.
- Produces:
  - `interface SetupFiles { loadState(): Promise<SelfhostState | null>; saveState(state: SelfhostState): Promise<void>; readWranglerToml(): Promise<string>; writeWorkerConfig(content: string): Promise<void> }`
  - `interface SetupDeps { wrangler: Wrangler; prompter: Prompter; files: SetupFiles; buildWeb: (apiUrl: string) => Promise<void>; fetch: typeof fetch; log: (line: string) => void; now: () => Date; sleep: (ms: number) => Promise<void>; env: Record<string, string | undefined>; nodeVersion: string; webDist: string; generateSecret: () => string }`
  - `interface SetupResult { appUrl: string; apiUrl: string; signInLink: SignInLink | null; warnings: string[] }`
  - `class StepError extends CliError`
  - `runSetup(deps: SetupDeps, options: CliOptions): Promise<SetupResult>`
  - Test fakes: `createMemoryFiles(): { files: { state: SelfhostState | null; workerConfig: string }; api: SetupFiles }` and `createFakeFetch(handler: (url: string, init?: RequestInit) => Response | Promise<Response>): typeof fetch`

- [ ] **Step 1: Add the file and fetch fakes**

Append to `packages/selfhost/src/test-fakes.ts`. Merge the new type imports into the import block at the top of the file:

```ts
import type { SetupFiles } from './setup.js'
import type { SelfhostState } from './state.js'

export function createMemoryFiles() {
  const files: { state: SelfhostState | null; workerConfig: string } = {
    state: null,
    workerConfig: '',
  }
  const api: SetupFiles = {
    loadState: async () => files.state,
    saveState: async (state) => {
      files.state = state
    },
    readWranglerToml: async () =>
      'name = "pancakemaker-api"\nmain = "src/index.ts"\ncompatibility_date = "2025-02-01"\n',
    writeWorkerConfig: async (content) => {
      files.workerConfig = content
    },
  }
  return { files, api }
}

export function createFakeFetch(
  handler: (url: string, init?: RequestInit) => Response | Promise<Response>,
): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) =>
    handler(input instanceof Request ? input.url : String(input), init)) as typeof fetch
}
```

- [ ] **Step 2: Write the failing tests**

`packages/selfhost/src/setup.test.ts`:

```ts
import { describe, it, expect } from 'vitest'
import { PassThrough } from 'node:stream'
import type { CliOptions } from './args.js'
import { CliError } from './errors.js'
import { createPrompter } from './prompts.js'
import { runSetup, type SetupDeps, type SetupFiles } from './setup.js'
import { FakeWrangler, createFakeFetch, createMemoryFiles } from './test-fakes.js'

const OPTIONS: CliOptions = { yes: true, withEmail: false, useExisting: false }
const FIRST_RUN: CliOptions = { ...OPTIONS, email: 'you@example.com' }

function makeDeps(
  wrangler: FakeWrangler,
  files: SetupFiles = createMemoryFiles().api,
  overrides: Partial<SetupDeps> = {},
): SetupDeps {
  return {
    wrangler,
    files,
    prompter: createPrompter(new PassThrough(), new PassThrough()),
    buildWeb: async () => {},
    fetch: createFakeFetch(() => new Response('ok')),
    log: () => {},
    now: () => new Date('2026-12-16T12:00:00.000Z'),
    sleep: async () => {},
    env: {},
    nodeVersion: 'v22.12.0',
    webDist: '/repo/apps/web/dist',
    generateSecret: () => 'generated-secret',
    ...overrides,
  }
}

describe('runSetup', () => {
  it('creates and deploys everything on a first install', async () => {
    // #given
    const wrangler = new FakeWrangler()

    // #when
    await runSetup(makeDeps(wrangler), FIRST_RUN)

    // #then
    expect(wrangler.calls).toEqual([
      'useAccount acc-1',
      'createPagesProject pancakemaker',
      'createD1 pancakemaker',
      'applyMigrations pancakemaker',
      'deployWorker',
      'putSecret JWT_SECRET',
      'deployPages pancakemaker',
      'executeSql pancakemaker',
    ])
  })

  it('changes only what it must on a second run', async () => {
    // #given
    const wrangler = new FakeWrangler()
    const memory = createMemoryFiles()
    await runSetup(makeDeps(wrangler, memory.api), FIRST_RUN)
    wrangler.calls = []

    // #when
    await runSetup(makeDeps(wrangler, memory.api), OPTIONS)

    // #then
    expect(wrangler.calls).toEqual([
      'useAccount acc-1',
      'applyMigrations pancakemaker',
      'deployWorker',
      'deployPages pancakemaker',
    ])
  })

  it('returns a sign-in link on the new app address', async () => {
    // #when
    const result = await runSetup(makeDeps(new FakeWrangler()), FIRST_RUN)

    // #then
    expect(
      result.signInLink?.url.startsWith('https://pancakemaker-abc.pages.dev/auth/verify?token='),
    ).toBe(true)
  })

  it('needs the sign-in email on a first install without a terminal', async () => {
    await expect(runSetup(makeDeps(new FakeWrangler()), OPTIONS)).rejects.toThrow('--email')
  })

  it('creates nothing when a required answer is missing', async () => {
    // #given
    const wrangler = new FakeWrangler()

    // #when
    await runSetup(makeDeps(wrangler), OPTIONS).catch(() => undefined)

    // #then
    expect(wrangler.calls).toEqual([])
  })

  it('needs an account choice when the login has several accounts', async () => {
    // #given
    const wrangler = new FakeWrangler()
    wrangler.accounts = [
      { id: 'acc-1', name: 'Personal' },
      { id: 'acc-2', name: 'Work' },
    ]

    // #then
    await expect(runSetup(makeDeps(wrangler), FIRST_RUN)).rejects.toThrow('--account-id')
  })

  it('asks for a Cloudflare login without a terminal', async () => {
    // #given
    const wrangler = new FakeWrangler()
    wrangler.loggedIn = false

    // #then
    await expect(runSetup(makeDeps(wrangler), FIRST_RUN)).rejects.toThrow('npx wrangler login')
  })

  it('stops a first install when a database with the same name exists', async () => {
    // #given
    const wrangler = new FakeWrangler()
    wrangler.databases.push({ name: 'pancakemaker', uuid: 'prod-db' })

    // #then
    await expect(runSetup(makeDeps(wrangler), FIRST_RUN)).rejects.toThrow('--use-existing')
  })

  it('stops a first install when a Worker with the same name exists', async () => {
    // #given
    const wrangler = new FakeWrangler()
    wrangler.workers.add('pancakemaker-api')

    // #then
    await expect(runSetup(makeDeps(wrangler), FIRST_RUN)).rejects.toThrow('--use-existing')
  })

  it('adopts same-named resources with --use-existing', async () => {
    // #given
    const wrangler = new FakeWrangler()
    wrangler.databases.push({ name: 'pancakemaker', uuid: 'earlier-db' })

    // #when
    await runSetup(makeDeps(wrangler), { ...FIRST_RUN, useExisting: true })

    // #then
    expect(wrangler.calls).not.toContain('createD1 pancakemaker')
  })

  it('uses --app-url in the Worker config', async () => {
    // #given
    const memory = createMemoryFiles()

    // #when
    await runSetup(makeDeps(new FakeWrangler(), memory.api), {
      ...FIRST_RUN,
      appUrl: 'https://money.example.com',
    })

    // #then
    expect(memory.files.workerConfig).toContain('"APP_URL": "https://money.example.com"')
  })

  it('needs the Resend key before changing anything when email is turned on', async () => {
    await expect(
      runSetup(makeDeps(new FakeWrangler()), {
        ...FIRST_RUN,
        withEmail: true,
        emailFrom: 'Ledger <signin@example.org>',
      }),
    ).rejects.toThrow('RESEND_API_KEY')
  })

  it('stores the Resend key from the environment', async () => {
    // #given
    const wrangler = new FakeWrangler()

    // #when
    await runSetup(makeDeps(wrangler, undefined, { env: { RESEND_API_KEY: 're_test' } }), {
      ...FIRST_RUN,
      withEmail: true,
      emailFrom: 'Ledger <signin@example.org>',
    })

    // #then
    expect(wrangler.calls).toContain('putSecret RESEND_API_KEY')
  })

  it('warns instead of failing when the API isn’t answering yet', async () => {
    // #given
    const fetch = createFakeFetch(
      (url) => new Response('', { status: url.endsWith('/health') ? 503 : 200 }),
    )

    // #when
    const result = await runSetup(makeDeps(new FakeWrangler(), undefined, { fetch }), FIRST_RUN)

    // #then
    expect(result.warnings).toEqual([expect.stringContaining('npm run doctor')])
  })

  it('names the step that failed', async () => {
    // #given
    const wrangler = new FakeWrangler()
    wrangler.applyMigrations = async () => {
      throw new CliError('wrangler d1 migrations apply failed.')
    }

    // #then
    await expect(runSetup(makeDeps(wrangler), FIRST_RUN)).rejects.toThrow(
      'Database migrations failed',
    )
  })

  it('saves what it created before a later step fails', async () => {
    // #given
    const wrangler = new FakeWrangler()
    const memory = createMemoryFiles()
    wrangler.applyMigrations = async () => {
      throw new CliError('wrangler d1 migrations apply failed.')
    }

    // #when
    await runSetup(makeDeps(wrangler, memory.api), FIRST_RUN).catch(() => undefined)

    // #then
    expect(memory.files.state?.databaseId).toBe('uuid-pancakemaker')
  })

  it('requires Node 22', async () => {
    await expect(
      runSetup(makeDeps(new FakeWrangler(), undefined, { nodeVersion: 'v20.11.0' }), FIRST_RUN),
    ).rejects.toThrow('Node 22')
  })
})
```

- [ ] **Step 3: Run the tests to see them fail**

Run: `cd packages/selfhost && PATH=/opt/homebrew/opt/node@22/bin:$PATH npx vitest run src/setup.test.ts`
Expected: FAIL, cannot resolve `./setup.js`.

- [ ] **Step 4: Implement**

`packages/selfhost/src/setup.ts`:

```ts
import { isValidEmail } from '@pancakemaker/shared'
import type { CliOptions } from './args.js'
import { readCompatibilityDate, renderWorkerConfig } from './config.js'
import { CliError, MissingInputError } from './errors.js'
import type { Prompter } from './prompts.js'
import { createSignInLink, type SignInLink } from './sign-in.js'
import { resolveNames, type ResourceNames, type SelfhostState } from './state.js'
import type { CloudflareAccount, Wrangler } from './wrangler.js'

const REQUIRED_NODE_MAJOR = 22
const HEALTH_ATTEMPTS = 12
const HEALTH_DELAY_MS = 5_000

export interface SetupFiles {
  loadState(): Promise<SelfhostState | null>
  saveState(state: SelfhostState): Promise<void>
  readWranglerToml(): Promise<string>
  writeWorkerConfig(content: string): Promise<void>
}

export interface SetupDeps {
  wrangler: Wrangler
  prompter: Prompter
  files: SetupFiles
  buildWeb: (apiUrl: string) => Promise<void>
  fetch: typeof fetch
  log: (line: string) => void
  now: () => Date
  sleep: (ms: number) => Promise<void>
  env: Record<string, string | undefined>
  nodeVersion: string
  webDist: string
  generateSecret: () => string
}

export interface SetupResult {
  appUrl: string
  apiUrl: string
  signInLink: SignInLink | null
  warnings: string[]
}

export class StepError extends CliError {
  constructor(step: string, cause: unknown) {
    const message = cause instanceof Error ? cause.message : String(cause)
    super(`${step} failed: ${message}`, cause instanceof CliError ? cause.hint : undefined)
    this.name = 'StepError'
  }
}

interface SetupAnswers {
  signInEmail: string | null
  emailEnabled: boolean
  emailFrom?: string
  resendKey?: string
}

function requireNodeVersion(version: string): void {
  const major = Number(version.replace(/^v/, '').split('.')[0])
  if (!(major >= REQUIRED_NODE_MAJOR)) {
    throw new CliError(
      `Pancakemaker needs Node ${REQUIRED_NODE_MAJOR} or later, and this is Node ${version}. Install Node ${REQUIRED_NODE_MAJOR}, then run setup again.`,
    )
  }
}

async function askOrFail(
  prompter: Prompter,
  question: string,
  what: string,
  how: string,
): Promise<string> {
  if (!prompter.interactive) throw new MissingInputError(what, how)
  const answer = await prompter.ask(question)
  if (!answer) throw new MissingInputError(what, how)
  return answer
}

async function askSecretOrFail(
  prompter: Prompter,
  question: string,
  what: string,
  how: string,
): Promise<string> {
  if (!prompter.interactive) throw new MissingInputError(what, how)
  const answer = await prompter.askSecret(question)
  if (!answer) throw new MissingInputError(what, how)
  return answer
}

async function askToEnableEmail(prompter: Prompter): Promise<boolean> {
  const answer = await prompter.ask(
    'Turn on email sign-in? It needs your own domain and a Resend account. Most people skip it. (y/N) ',
  )
  return answer.toLowerCase().startsWith('y')
}

async function collectAnswers(
  deps: SetupDeps,
  options: CliOptions,
  saved: SelfhostState | null,
): Promise<SetupAnswers> {
  const firstInstall = saved === null
  const signInEmail =
    options.email ??
    (firstInstall
      ? await askOrFail(
          deps.prompter,
          'Email you’ll sign in with: ',
          'the email you’ll sign in with',
          'Pass --email <address>.',
        )
      : null)
  if (signInEmail !== null && !isValidEmail(signInEmail.trim().toLowerCase())) {
    throw new CliError(`"${signInEmail}" is not a valid email address.`)
  }

  const emailEnabled =
    options.withEmail ||
    (saved?.emailEnabled ??
      (deps.prompter.interactive && !options.yes && (await askToEnableEmail(deps.prompter))))
  if (!emailEnabled) {
    return { signInEmail, emailEnabled: false }
  }

  const emailFrom =
    options.emailFrom ??
    saved?.emailFrom ??
    (await askOrFail(
      deps.prompter,
      'Sender address, for example Pancakemaker <signin@yourdomain.com>: ',
      'the sender address for sign-in emails',
      'Pass --email-from "Name <address@yourdomain.com>".',
    ))
  const turningEmailOn = !saved?.emailEnabled
  const resendKey =
    deps.env.RESEND_API_KEY ??
    (turningEmailOn
      ? await askSecretOrFail(
          deps.prompter,
          'Resend API key (hidden): ',
          'the Resend API key',
          'Set the RESEND_API_KEY environment variable.',
        )
      : undefined)
  return { signInEmail, emailEnabled: true, emailFrom, resendKey }
}

function describeAccounts(accounts: CloudflareAccount[]): string {
  return accounts.map((account) => `${account.name} (${account.id})`).join(', ')
}

async function chooseAccount(
  prompter: Prompter,
  accounts: CloudflareAccount[],
  wanted: string | undefined,
): Promise<string> {
  if (wanted) {
    if (!accounts.some((account) => account.id === wanted)) {
      throw new CliError(
        `Cloudflare account ${wanted} isn’t available to this login. Available accounts: ${describeAccounts(accounts)}.`,
      )
    }
    return wanted
  }
  if (accounts.length === 0) {
    throw new CliError('This Cloudflare login has no accounts.')
  }
  if (accounts.length === 1) {
    return accounts[0].id
  }
  const list = accounts
    .map((account, i) => `  ${i + 1}. ${account.name} (${account.id})`)
    .join('\n')
  const answer = await askOrFail(
    prompter,
    `Which Cloudflare account?\n${list}\nNumber: `,
    'which Cloudflare account to use',
    `Pass --account-id <id>. Available accounts: ${describeAccounts(accounts)}.`,
  )
  const account = accounts[Number(answer) - 1]
  if (!account) {
    throw new CliError(`"${answer}" isn’t one of the listed accounts.`)
  }
  return account.id
}

async function connectAccount(
  deps: SetupDeps,
  options: CliOptions,
  saved: SelfhostState | null,
): Promise<string> {
  let who = await deps.wrangler.whoami()
  if (!who.loggedIn) {
    if (!deps.prompter.interactive) {
      throw new CliError(
        'You’re not logged in to Cloudflare. Run npx wrangler login, then run setup again.',
      )
    }
    await deps.wrangler.login()
    who = await deps.wrangler.whoami()
    if (!who.loggedIn) {
      throw new CliError(
        'Cloudflare login didn’t finish. Run npx wrangler login, then run setup again.',
      )
    }
  }
  const accountId = await chooseAccount(
    deps.prompter,
    who.accounts,
    options.accountId ?? saved?.accountId,
  )
  deps.wrangler.useAccount(accountId)
  return accountId
}

async function refuseExistingResources(wrangler: Wrangler, names: ResourceNames): Promise<void> {
  const taken: string[] = []
  if ((await wrangler.listPagesProjects()).some((p) => p.name === names.pagesProject)) {
    taken.push(`Pages project "${names.pagesProject}"`)
  }
  if ((await wrangler.listD1()).some((d) => d.name === names.databaseName)) {
    taken.push(`D1 database "${names.databaseName}"`)
  }
  if (await wrangler.workerExists(names.workerName)) {
    taken.push(`Worker "${names.workerName}"`)
  }
  if (taken.length > 0) {
    throw new CliError(
      `This Cloudflare account already has a ${taken.join(', ')}. If it’s from an earlier Pancakemaker setup, run setup again with --use-existing. Otherwise pick other names with --pages-project, --database-name and --worker-name.`,
    )
  }
}

async function ensurePagesProject(deps: SetupDeps, name: string): Promise<string> {
  const find = async () =>
    (await deps.wrangler.listPagesProjects()).find((project) => project.name === name)
  let project = await find()
  if (!project) {
    deps.log(`  Creating Pages project ${name}`)
    await deps.wrangler.createPagesProject(name)
    project = await find()
  }
  const domain = project?.domains.find((d) => d.endsWith('.pages.dev'))
  if (!domain) {
    throw new CliError(`Couldn’t find the pages.dev address of Pages project ${name}.`)
  }
  return `https://${domain}`
}

async function ensureDatabase(deps: SetupDeps, name: string): Promise<string> {
  const find = async () => (await deps.wrangler.listD1()).find((db) => db.name === name)
  let database = await find()
  if (!database) {
    deps.log(`  Creating D1 database ${name}`)
    await deps.wrangler.createD1(name)
    database = await find()
  }
  if (!database) {
    throw new CliError(`Couldn’t find D1 database ${name} after creating it.`)
  }
  return database.uuid
}

async function writeSettings(deps: SetupDeps, state: SelfhostState): Promise<void> {
  const compatibilityDate = readCompatibilityDate(await deps.files.readWranglerToml())
  await deps.files.writeWorkerConfig(renderWorkerConfig(state, compatibilityDate))
  await deps.files.saveState(state)
}

async function deployWorker(deps: SetupDeps, state: SelfhostState): Promise<string> {
  const deployedUrl = await deps.wrangler.deployWorker()
  const apiUrl = state.apiUrl ?? deployedUrl
  if (!apiUrl) {
    throw new CliError(
      'Deployed, but couldn’t find the workers.dev address in wrangler’s output. Run setup again with --api-url and the Worker address shown above.',
    )
  }
  await deps.files.saveState({ ...state, apiUrl })
  return apiUrl
}

async function ensureSecrets(
  deps: SetupDeps,
  workerName: string,
  resendKey: string | undefined,
): Promise<void> {
  const existing = await deps.wrangler.listSecrets(workerName)
  if (!existing.includes('JWT_SECRET')) {
    deps.log('  Creating the sign-in secret')
    await deps.wrangler.putSecret(workerName, 'JWT_SECRET', deps.generateSecret())
  }
  if (resendKey) {
    await deps.wrangler.putSecret(workerName, 'RESEND_API_KEY', resendKey)
  }
}

async function waitForOk(deps: SetupDeps, url: string): Promise<boolean> {
  for (let attempt = 1; attempt <= HEALTH_ATTEMPTS; attempt++) {
    const ok = await deps.fetch(url).then(
      (res) => res.ok,
      () => false,
    )
    if (ok) return true
    if (attempt < HEALTH_ATTEMPTS) await deps.sleep(HEALTH_DELAY_MS)
  }
  return false
}

async function checkHealth(deps: SetupDeps, apiUrl: string, appUrl: string): Promise<string[]> {
  deps.log('→ Health check')
  const warnings: string[] = []
  const targets: [string, string][] = [
    ['The API', `${apiUrl}/health`],
    ['The app', appUrl],
  ]
  for (const [label, url] of targets) {
    if (!(await waitForOk(deps, url))) {
      warnings.push(
        `${label} at ${url} isn’t answering yet. New addresses can take a few minutes. Run npm run doctor in a few minutes to check.`,
      )
    }
  }
  return warnings
}

async function runStep<T>(deps: SetupDeps, name: string, action: () => Promise<T>): Promise<T> {
  deps.log(`→ ${name}`)
  try {
    return await action()
  } catch (error) {
    if (error instanceof StepError) throw error
    throw new StepError(name, error)
  }
}

export async function runSetup(deps: SetupDeps, options: CliOptions): Promise<SetupResult> {
  requireNodeVersion(deps.nodeVersion)
  const saved = await deps.files.loadState()
  const names = resolveNames(saved, options)
  const answers = await collectAnswers(deps, options, saved)

  const accountId = await runStep(deps, 'Cloudflare login', () =>
    connectAccount(deps, options, saved),
  )
  if (saved === null && !options.useExisting) {
    await runStep(deps, 'Name check', () => refuseExistingResources(deps.wrangler, names))
  }
  const pagesUrl = await runStep(deps, 'Frontend project', () =>
    ensurePagesProject(deps, names.pagesProject),
  )
  const databaseId = await runStep(deps, 'Database', () => ensureDatabase(deps, names.databaseName))

  const sameProject = saved?.pagesProject === names.pagesProject ? saved : null
  const sameWorker = saved?.workerName === names.workerName ? saved : null
  const appUrl = options.appUrl ?? sameProject?.appUrl ?? pagesUrl
  const state: SelfhostState = {
    version: 1,
    accountId,
    ...names,
    databaseId,
    appUrl,
    apiUrl: options.apiUrl ?? sameWorker?.apiUrl,
    emailEnabled: answers.emailEnabled,
    emailFrom: answers.emailFrom,
  }

  await runStep(deps, 'Settings', () => writeSettings(deps, state))
  await runStep(deps, 'Database migrations', () =>
    deps.wrangler.applyMigrations(names.databaseName),
  )
  const apiUrl = await runStep(deps, 'Worker deploy', () => deployWorker(deps, state))
  await runStep(deps, 'Secrets', () => ensureSecrets(deps, names.workerName, answers.resendKey))
  await runStep(deps, 'Frontend deploy', async () => {
    await deps.buildWeb(apiUrl)
    await deps.wrangler.deployPages(names.pagesProject, deps.webDist)
  })

  const warnings = await checkHealth(deps, apiUrl, appUrl)
  const signInEmail = answers.signInEmail
  const signInLink =
    signInEmail === null
      ? null
      : await runStep(deps, 'Sign-in link', () =>
          createSignInLink(
            { wrangler: deps.wrangler, now: deps.now },
            { databaseName: names.databaseName, appUrl, email: signInEmail },
          ),
        )

  return { appUrl, apiUrl, signInLink, warnings }
}
```

- [ ] **Step 5: Run the tests to see them pass**

Run: `cd packages/selfhost && PATH=/opt/homebrew/opt/node@22/bin:$PATH npx vitest run src/setup.test.ts`
Expected: PASS, 17 tests.

- [ ] **Step 6: Commit**

```bash
git add packages/selfhost/src
git commit -m "$(cat <<'EOF'
feat: add npm run setup for self-hosting on Cloudflare

Setup checks what already exists before each step, so running it again
upgrades an install. All questions come first, so agents fail before
anything is created. A first install refuses to adopt same-named
resources without --use-existing, which keeps it from deploying over
another app, including pancakemaker.com in the maintainer's account.

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
EOF
)"
```

### Task 13: The doctor command

**Files:**

- Create: `packages/selfhost/src/doctor.ts`
- Create: `packages/selfhost/src/doctor.test.ts`

**Interfaces:**

- Consumes: `Wrangler` (Task 10), `SelfhostState` (Task 9), `FakeWrangler` and `createFakeFetch` (Tasks 11–12).
- Produces: `interface CheckResult { name: string; ok: boolean; fix?: string; detail?: string }`, `interface DoctorDeps { wrangler: Wrangler; fetch: typeof fetch; loadState: () => Promise<SelfhostState | null> }`, `runDoctor(deps: DoctorDeps): Promise<CheckResult[]>`, `frontendUsesApi(fetchFn: typeof fetch, appUrl: string, apiUrl: string): Promise<boolean>`.

- [ ] **Step 1: Write the failing tests**

`packages/selfhost/src/doctor.test.ts`:

```ts
import { describe, it, expect } from 'vitest'
import { runDoctor, type CheckResult } from './doctor.js'
import { CliError } from './errors.js'
import type { SelfhostState } from './state.js'
import { FakeWrangler, createFakeFetch } from './test-fakes.js'

const APP = 'https://pancakemaker-abc.pages.dev'
const API = 'https://pancakemaker-api.me.workers.dev'

const STATE: SelfhostState = {
  version: 1,
  accountId: 'acc-1',
  workerName: 'pancakemaker-api',
  databaseName: 'pancakemaker',
  databaseId: 'uuid-pancakemaker',
  pagesProject: 'pancakemaker',
  appUrl: APP,
  apiUrl: API,
  emailEnabled: false,
}

interface Site {
  allowedOrigin?: string
  bundle?: string
  apiDown?: boolean
}

function siteFetch(site: Site = {}) {
  return createFakeFetch((url, init) => {
    if (url === `${API}/health`) {
      if (site.apiDown) throw new TypeError('fetch failed')
      if (init?.method === 'OPTIONS') {
        return new Response(null, {
          status: 204,
          headers: { 'Access-Control-Allow-Origin': site.allowedOrigin ?? APP },
        })
      }
      return new Response('{"status":"ok"}')
    }
    if (url === APP) {
      return new Response('<script type="module" crossorigin src="/assets/index-abc.js"></script>')
    }
    if (url === `${APP}/assets/index-abc.js`) {
      return new Response(site.bundle ?? `const API_URL="${API}"`)
    }
    return new Response('', { status: 404 })
  })
}

function healthyWrangler(): FakeWrangler {
  const wrangler = new FakeWrangler()
  wrangler.secrets.set('pancakemaker-api', new Set(['JWT_SECRET']))
  return wrangler
}

function check(results: CheckResult[], name: string): CheckResult | undefined {
  return results.find((result) => result.name === name)
}

describe('runDoctor', () => {
  it('reports only the missing settings when setup hasn’t run', async () => {
    // #when
    const results = await runDoctor({
      wrangler: healthyWrangler(),
      fetch: siteFetch(),
      loadState: async () => null,
    })

    // #then
    expect(results).toEqual([{ name: 'Settings exist', ok: false, fix: 'Run npm run setup' }])
  })

  it('explains a damaged settings file instead of crashing', async () => {
    // #when
    const results = await runDoctor({
      wrangler: healthyWrangler(),
      fetch: siteFetch(),
      loadState: async () => {
        throw new CliError('.selfhost.json isn’t valid: it isn’t valid JSON.')
      },
    })

    // #then
    expect(results[0].detail).toContain('isn’t valid JSON')
  })

  it('passes every check on a healthy install', async () => {
    // #when
    const results = await runDoctor({
      wrangler: healthyWrangler(),
      fetch: siteFetch(),
      loadState: async () => STATE,
    })

    // #then
    expect(results.every((result) => result.ok)).toBe(true)
  })

  it('flags an API that doesn’t accept the app’s address', async () => {
    // #when
    const results = await runDoctor({
      wrangler: healthyWrangler(),
      fetch: siteFetch({ allowedOrigin: 'https://pancakemaker.com' }),
      loadState: async () => STATE,
    })

    // #then
    expect(check(results, 'API accepts the app')?.ok).toBe(false)
  })

  it('flags pending migrations', async () => {
    // #given
    const wrangler = healthyWrangler()
    wrangler.pendingMigrations = true

    // #when
    const results = await runDoctor({ wrangler, fetch: siteFetch(), loadState: async () => STATE })

    // #then
    expect(check(results, 'Migrations applied')?.ok).toBe(false)
  })

  it('flags a missing sign-in secret', async () => {
    // #when
    const results = await runDoctor({
      wrangler: new FakeWrangler(),
      fetch: siteFetch(),
      loadState: async () => STATE,
    })

    // #then
    expect(check(results, 'Sign-in secret set')?.ok).toBe(false)
  })

  it('flags email that is on without a Resend key', async () => {
    // #when
    const results = await runDoctor({
      wrangler: healthyWrangler(),
      fetch: siteFetch(),
      loadState: async () => ({
        ...STATE,
        emailEnabled: true,
        emailFrom: 'Ledger <s@example.org>',
      }),
    })

    // #then
    expect(check(results, 'Email configured')?.ok).toBe(false)
  })

  it('flags a frontend built for a different API', async () => {
    // #when
    const results = await runDoctor({
      wrangler: healthyWrangler(),
      fetch: siteFetch({ bundle: 'const API_URL="https://api.pancakemaker.com"' }),
      loadState: async () => STATE,
    })

    // #then
    expect(check(results, 'Frontend uses this API')?.ok).toBe(false)
  })

  it('reports an unreachable API as a failed check', async () => {
    // #when
    const results = await runDoctor({
      wrangler: healthyWrangler(),
      fetch: siteFetch({ apiDown: true }),
      loadState: async () => STATE,
    })

    // #then
    expect(check(results, 'API is up')).toEqual({
      name: 'API is up',
      ok: false,
      fix: 'Run npm run setup',
      detail: 'fetch failed',
    })
  })
})
```

- [ ] **Step 2: Run the tests to see them fail**

Run: `cd packages/selfhost && PATH=/opt/homebrew/opt/node@22/bin:$PATH npx vitest run src/doctor.test.ts`
Expected: FAIL, cannot resolve `./doctor.js`.

- [ ] **Step 3: Implement**

`packages/selfhost/src/doctor.ts`:

```ts
import type { SelfhostState } from './state.js'
import type { Wrangler } from './wrangler.js'

export interface CheckResult {
  name: string
  ok: boolean
  fix?: string
  detail?: string
}

export interface DoctorDeps {
  wrangler: Wrangler
  fetch: typeof fetch
  loadState: () => Promise<SelfhostState | null>
}

const SETTINGS = 'Settings exist'
const RUN_SETUP = 'Run npm run setup'

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function fail(name: string, fix: string, detail?: string): CheckResult {
  return detail === undefined ? { name, ok: false, fix } : { name, ok: false, fix, detail }
}

async function check(
  name: string,
  fix: string,
  test: () => Promise<boolean>,
): Promise<CheckResult> {
  try {
    return (await test()) ? { name, ok: true } : fail(name, fix)
  } catch (error) {
    return fail(name, fix, errorMessage(error))
  }
}

export async function frontendUsesApi(
  fetchFn: typeof fetch,
  appUrl: string,
  apiUrl: string,
): Promise<boolean> {
  const html = await (await fetchFn(appUrl)).text()
  const scripts = [...html.matchAll(/<script[^>]+src="([^"]+)"/g)].map((match) =>
    new URL(match[1], appUrl).toString(),
  )
  for (const src of scripts) {
    if ((await (await fetchFn(src)).text()).includes(apiUrl)) return true
  }
  return false
}

export async function runDoctor(deps: DoctorDeps): Promise<CheckResult[]> {
  let saved: SelfhostState | null
  try {
    saved = await deps.loadState()
  } catch (error) {
    return [fail(SETTINGS, RUN_SETUP, errorMessage(error))]
  }
  if (!saved?.apiUrl) {
    return [fail(SETTINGS, RUN_SETUP)]
  }
  const state = saved
  const apiUrl = saved.apiUrl

  let secretNames: Promise<string[]> | undefined
  const getSecrets = () => (secretNames ??= deps.wrangler.listSecrets(state.workerName))

  const results: CheckResult[] = [{ name: SETTINGS, ok: true }]
  results.push(
    await check('Logged in to the right account', 'Run npx wrangler login', async () => {
      const who = await deps.wrangler.whoami()
      return who.loggedIn && who.accounts.some((account) => account.id === state.accountId)
    }),
  )
  deps.wrangler.useAccount(state.accountId)

  results.push(
    await check('API is up', RUN_SETUP, async () => (await deps.fetch(`${apiUrl}/health`)).ok),
  )
  results.push(
    await check(
      'API accepts the app',
      `The API doesn’t allow ${state.appUrl}. Run npm run setup (add --app-url for a custom domain).`,
      async () => {
        const res = await deps.fetch(`${apiUrl}/health`, {
          method: 'OPTIONS',
          headers: { Origin: state.appUrl, 'Access-Control-Request-Method': 'GET' },
        })
        return res.headers.get('Access-Control-Allow-Origin') === state.appUrl
      },
    ),
  )
  results.push(
    await check(
      'Migrations applied',
      RUN_SETUP,
      async () => !(await deps.wrangler.hasPendingMigrations(state.databaseName)),
    ),
  )
  results.push(
    await check('Sign-in secret set', RUN_SETUP, async () =>
      (await getSecrets()).includes('JWT_SECRET'),
    ),
  )
  if (state.emailEnabled) {
    results.push(
      await check(
        'Email configured',
        'Set RESEND_API_KEY, then run npm run setup -- --with-email --email-from "Name <address@yourdomain.com>"',
        async () => Boolean(state.emailFrom) && (await getSecrets()).includes('RESEND_API_KEY'),
      ),
    )
  }
  results.push(
    await check('Frontend is up', RUN_SETUP, async () => (await deps.fetch(state.appUrl)).ok),
  )
  results.push(
    await check('Frontend uses this API', 'Run npm run setup to rebuild the frontend', () =>
      frontendUsesApi(deps.fetch, state.appUrl, apiUrl),
    ),
  )
  return results
}
```

- [ ] **Step 4: Run the tests to see them pass**

Run: `cd packages/selfhost && PATH=/opt/homebrew/opt/node@22/bin:$PATH npx vitest run src/doctor.test.ts`
Expected: PASS, 9 tests.

- [ ] **Step 5: Commit**

```bash
git add packages/selfhost/src
git commit -m "$(cat <<'EOF'
feat: add npm run doctor to check a self-hosted install

Each check names its fix, so a person or an agent can loop until it's
clean. A damaged settings file is reported, not thrown.

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
EOF
)"
```

### Task 14: Wire up the CLI, test it on a real account and open PR 2

**Files:**

- Create: `packages/selfhost/src/report.ts`
- Create: `packages/selfhost/src/report.test.ts`
- Create: `packages/selfhost/src/cli.ts`

**Interfaces:**

- Consumes: everything from Tasks 8–13.
- Produces: `formatSummary(result: SetupResult): string[]`, `formatSignInLink(link: SignInLink): string[]`, `formatChecks(results: CheckResult[]): string[]`, `formatError(error: unknown): string[]`. The entry point is `packages/selfhost/dist/cli.js`.

- [ ] **Step 1: Write the failing tests**

`packages/selfhost/src/report.test.ts`:

```ts
import { describe, it, expect } from 'vitest'
import { CliError } from './errors.js'
import { formatChecks, formatError, formatSummary } from './report.js'

describe('formatChecks', () => {
  it('shows the fix under a failed check', () => {
    // #when
    const lines = formatChecks([
      { name: 'API is up', ok: true },
      { name: 'Migrations applied', ok: false, fix: 'Run npm run setup' },
    ])

    // #then
    expect(lines.slice(0, 3)).toEqual([
      '✓ API is up',
      '✗ Migrations applied',
      '    Fix: Run npm run setup',
    ])
  })

  it('counts failures', () => {
    expect(formatChecks([{ name: 'API is up', ok: false, fix: 'x' }]).at(-1)).toBe(
      '1 check failed.',
    )
  })
})

describe('formatSummary', () => {
  const result = {
    appUrl: 'https://pancakemaker-abc.pages.dev',
    apiUrl: 'https://pancakemaker-api.me.workers.dev',
    signInLink: {
      email: 'you@example.com',
      url: 'https://pancakemaker-abc.pages.dev/auth/verify?token=t',
      code: '123456',
      expiresAt: '2026-12-16T13:00:00.000Z',
    },
    warnings: [],
  }

  it('includes the sign-in link', () => {
    expect(formatSummary(result)).toContain(
      '  https://pancakemaker-abc.pages.dev/auth/verify?token=t',
    )
  })

  it('explains how to update', () => {
    expect(formatSummary(result)).toContain('  • Update later: git pull && npm run setup')
  })
})

describe('formatError', () => {
  it('shows the hint under the message', () => {
    expect(formatError(new CliError('wrangler deploy failed.', 'Authentication error'))).toEqual([
      '✗ wrangler deploy failed.',
      '  Authentication error',
    ])
  })
})
```

- [ ] **Step 2: Run the tests to see them fail**

Run: `cd packages/selfhost && PATH=/opt/homebrew/opt/node@22/bin:$PATH npx vitest run src/report.test.ts`
Expected: FAIL, cannot resolve `./report.js`.

- [ ] **Step 3: Implement the report and the entry point**

`packages/selfhost/src/report.ts`:

```ts
import type { CheckResult } from './doctor.js'
import { CliError } from './errors.js'
import type { SetupResult } from './setup.js'
import { SIGN_IN_LINK_EXPIRY_MINUTES, type SignInLink } from './sign-in.js'

export function formatSignInLink(link: SignInLink): string[] {
  return [
    `Sign in as ${link.email} (works for ${SIGN_IN_LINK_EXPIRY_MINUTES} minutes):`,
    `  ${link.url}`,
    `  Or choose Sign in, enter ${link.email}, then the code ${link.code}.`,
  ]
}

export function formatSummary(result: SetupResult): string[] {
  return [
    '',
    '✓ Pancakemaker is running.',
    '',
    `  App: ${result.appUrl}`,
    `  API: ${result.apiUrl}`,
    ...result.warnings.flatMap((warning) => ['', `! ${warning}`]),
    ...(result.signInLink ? ['', ...formatSignInLink(result.signInLink)] : []),
    '',
    'Next:',
    '  • Install it on your phone: open the app address in your phone’s browser, then choose Add to Home Screen.',
    '  • Add another device: on a signed-in device, open Settings → Add a device.',
    '  • Add a family member: npm run sign-in-link -- their@email.com',
    '  • Check on it: npm run doctor',
    '  • Update later: git pull && npm run setup',
  ]
}

export function formatChecks(results: CheckResult[]): string[] {
  const lines = results.flatMap((result) =>
    result.ok
      ? [`✓ ${result.name}`]
      : [
          `✗ ${result.name}`,
          ...(result.detail ? [`    ${result.detail}`] : []),
          ...(result.fix ? [`    Fix: ${result.fix}`] : []),
        ],
  )
  const failures = results.filter((result) => !result.ok).length
  return [
    ...lines,
    '',
    failures === 0
      ? 'Everything looks good.'
      : `${failures} check${failures === 1 ? '' : 's'} failed.`,
  ]
}

export function formatError(error: unknown): string[] {
  if (error instanceof CliError) {
    return [`✗ ${error.message}`, ...(error.hint ? [`  ${error.hint}`] : [])]
  }
  const detail = error instanceof Error ? (error.stack ?? error.message) : String(error)
  return [`✗ Unexpected error: ${detail}`]
}
```

`packages/selfhost/src/cli.ts`:

```ts
import { randomBytes } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseCliArgs } from './args.js'
import { runDoctor } from './doctor.js'
import { CliError, UsageError } from './errors.js'
import { repoPaths, type RepoPaths } from './paths.js'
import { npmCommand, runCommand } from './process.js'
import { createPrompter } from './prompts.js'
import { formatChecks, formatError, formatSignInLink, formatSummary } from './report.js'
import { runSetup, type SetupFiles } from './setup.js'
import { createSignInLink } from './sign-in.js'
import { loadStateFile, saveStateFile } from './state.js'
import { createWrangler, resolveWranglerBin, type Wrangler } from './wrangler.js'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')

function print(lines: string[]): void {
  process.stdout.write(`${lines.join('\n')}\n`)
}

function createFiles(paths: RepoPaths): SetupFiles {
  return {
    loadState: () => loadStateFile(paths.stateFile),
    saveState: (state) => saveStateFile(paths.stateFile, state),
    readWranglerToml: () => readFile(paths.wranglerToml, 'utf8'),
    writeWorkerConfig: (content) => writeFile(paths.workerConfigFile, content),
  }
}

function createWebBuilder(paths: RepoPaths): (apiUrl: string) => Promise<void> {
  return async (apiUrl) => {
    const npm = npmCommand(['run', 'build', '-w', '@pancakemaker/web'])
    const result = await runCommand(npm.command, npm.args, {
      cwd: paths.root,
      env: { VITE_API_URL: apiUrl },
      interactive: true,
    })
    if (result.code !== 0) {
      throw new CliError('Building the frontend failed. See the output above.')
    }
  }
}

async function signInLinkCommand(
  wrangler: Wrangler,
  files: SetupFiles,
  email: string | undefined,
): Promise<number> {
  if (!email) {
    throw new UsageError(
      'Pass the email to create a link for, for example: npm run sign-in-link -- you@example.com',
    )
  }
  const state = await files.loadState()
  if (!state) {
    throw new CliError('No self-hosted install found here. Run npm run setup first.')
  }
  wrangler.useAccount(state.accountId)
  const link = await createSignInLink(
    { wrangler, now: () => new Date() },
    { databaseName: state.databaseName, appUrl: state.appUrl, email },
  )
  print(formatSignInLink(link))
  return 0
}

async function main(argv: string[]): Promise<number> {
  const { command, options, positionals } = parseCliArgs(argv)
  const paths = repoPaths(ROOT)
  const files = createFiles(paths)
  const wrangler = createWrangler({
    run: runCommand,
    nodePath: process.execPath,
    wranglerBin: resolveWranglerBin(paths.workerDir),
    paths,
  })

  if (command === 'doctor') {
    const results = await runDoctor({ wrangler, fetch, loadState: files.loadState })
    print(formatChecks(results))
    return results.every((result) => result.ok) ? 0 : 1
  }

  if (command === 'sign-in-link') {
    return signInLinkCommand(wrangler, files, positionals[0])
  }

  const prompter = createPrompter(process.stdin, process.stdout)
  try {
    const result = await runSetup(
      {
        wrangler,
        prompter,
        files,
        buildWeb: createWebBuilder(paths),
        fetch,
        log: (line) => print([line]),
        now: () => new Date(),
        sleep: (ms) => new Promise((done) => setTimeout(done, ms)),
        env: process.env,
        nodeVersion: process.version,
        webDist: paths.webDist,
        generateSecret: () => randomBytes(32).toString('base64url'),
      },
      options,
    )
    print(formatSummary(result))
    return 0
  } finally {
    prompter.close()
  }
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code
  },
  (error: unknown) => {
    print(formatError(error))
    print(['', 'Run npm run doctor for a checkup.'])
    process.exitCode = 1
  },
)
```

- [ ] **Step 4: Run the package tests and build**

Run: `cd packages/selfhost && PATH=/opt/homebrew/opt/node@22/bin:$PATH npx vitest run && PATH=/opt/homebrew/opt/node@22/bin:$PATH npx tsc`
Expected: all tests pass, and `dist/cli.js` exists.

- [ ] **Step 5: Smoke-test the commands that don't touch Cloudflare**

Run: `PATH=/opt/homebrew/opt/node@22/bin:$PATH npm run doctor; echo "exit $?"`
Expected: `✗ Settings exist`, `Fix: Run npm run setup`, `1 check failed.`, `exit 1`.

Run: `PATH=/opt/homebrew/opt/node@22/bin:$PATH npm run sign-in-link; echo "exit $?"`
Expected: `✗ Pass the email to create a link for…`, `exit 1`.

Run: `PATH=/opt/homebrew/opt/node@22/bin:$PATH npm run setup -- --yes < /dev/null; echo "exit $?"`
Expected: `✗ Missing the email you’ll sign in with. Pass --email <address>.`, `exit 1`, and no `.selfhost.json` created.

- [ ] **Step 6: Commit**

```bash
git add packages/selfhost/src
git commit -m "$(cat <<'EOF'
feat: wire up the setup, doctor and sign-in-link commands

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
EOF
)"
```

- [ ] **Step 7: End-to-end run on a real account (ask the user first)**

This creates a Worker, a Pages project and a D1 database on the user's Cloudflare account. Get the user's OK before starting. Always pass test names: in the maintainer's account, the default names are pancakemaker.com's production resources, and the name check would stop setup anyway. Ask the user which email to use.

```bash
PATH=/opt/homebrew/opt/node@22/bin:$PATH npm run setup -- \
  --worker-name pancakemaker-selfhost-test \
  --database-name pancakemaker-selfhost-test \
  --pages-project pancakemaker-selfhost-test \
  --email <the user's email>
```

Check each of these, and write down anything that differs:

1. Setup ends with `✓ Pancakemaker is running.`, a sign-in link and a code.
2. Run `npm run setup` again with no flags. No create calls appear in the log, and the sign-in secret isn't recreated.
3. `npm run doctor` passes every check. If the app check fails because the address is brand new, wait two minutes and run it again.
4. Open the printed link in a browser. You land signed in on the new app.
5. On that device, open Settings → **Add a device** and get a code. In a private window, open the app, choose Sign in, enter the same email, and see the "This server doesn’t send email" screen. Enter the code and get signed in.
6. `npm run sign-in-link -- family@example.com` prints a link, and opening it signs in to an empty ledger.

Clean up afterwards. Run these from `apps/web`, which has no wrangler config, and confirm each prompt:

```bash
cd apps/web
npx wrangler delete --name pancakemaker-selfhost-test
npx wrangler pages project delete pancakemaker-selfhost-test
npx wrangler d1 delete pancakemaker-selfhost-test
cd ../..
rm .selfhost.json workers/api/wrangler.selfhost.jsonc
```

If a step misbehaves, fix it with a failing test first (TDD), then rerun from that step. After three failed attempts at the same problem, stop and report to the user.

- [ ] **Step 8: Full verification, push and open PR 2**

Run: `PATH=/opt/homebrew/opt/node@22/bin:$PATH npm run build && PATH=/opt/homebrew/opt/node@22/bin:$PATH npm run test && npx prettier --check .`
Expected: all exit 0.

```bash
git push -u origin feat/selfhost-cli
gh pr create --title "Self-host CLI: npm run setup, doctor and sign-in-link" --body "$(cat <<'EOF'
## Summary

- New `packages/selfhost` CLI.
- `npm run setup` creates or finds the Pages project and D1 database, applies migrations, deploys the Worker, sets secrets, deploys the frontend and prints a sign-in link. Running it again upgrades.
- `npm run doctor` checks a deployment and names a fix for each failure.
- `npm run sign-in-link -- you@example.com` creates a 60-minute sign-in link, for the first device or a family member.
- Settings live in gitignored `.selfhost.json` and `workers/api/wrangler.selfhost.jsonc`. Production config is untouched.
- A first install refuses to adopt same-named resources without `--use-existing`, so it can't deploy over pancakemaker.com in the maintainer's account.

## Tested

- Unit tests with a fake wrangler for every step and check.
- End-to-end run on a real account with `pancakemaker-selfhost-test` resources, deleted afterwards. Results: <fill in from Step 7>.

Spec: `docs/plans/2026-12-16-self-hosting-design.md`

🤖 Generated with [Claude Code](https://claude.com/claude-code)
EOF
)"
gh pr checks --watch
```

Replace `<fill in from Step 7>` with what actually happened in Step 7 before running `gh pr create`. Report the PR URL and the CI result to the user. Don't merge.

---

## PR 3: Docs and the AI Path

Branch: `docs/self-hosting`. Start from `main` after PR 2 is merged, or branch from `feat/selfhost-cli` and target it.

### Task 15: SELF_HOSTING.md, README, /self-host and llms.txt

**Files:**

- Create: `SELF_HOSTING.md`
- Create: `.claude/commands/self-host.md`
- Modify: `README.md`
- Modify: `apps/web/public/llms.txt`

**Interfaces:**

- Consumes: the commands and flags from PR 2 exactly as built. Re-read `packages/selfhost/src/args.ts` and check that every flag named below exists.

- [ ] **Step 1: Create the branch**

```bash
git checkout main && git pull
git checkout -b docs/self-hosting
```

- [ ] **Step 2: Write `SELF_HOSTING.md`**

````markdown
# Run Your Own Pancakemaker

This guide sets up a private copy of Pancakemaker on your own Cloudflare account: your own app address, your own sync server and your own database.

## What this sets up

- **Your ledger stays in your browser**, exactly as on pancakemaker.com. Pancakemaker works offline.
- **The sync copy lives in a D1 database on your Cloudflare account.** It's what lets your phone and laptop share one ledger.
- **Nothing is sent to pancakemaker.com.**
- **You don't need a domain or an email service.** You sign in with a link that setup prints, then add more devices from Settings.

## What you need

- A free [Cloudflare account](https://dash.cloudflare.com/sign-up).
- Either git and [Node 22](https://nodejs.org/), or an AI coding agent such as Claude Code, Codex or Cursor that can install them for you.
- About 10 minutes.

## Set up

**With an AI agent**, paste this:

```
Set up my own Pancakemaker on my Cloudflare account.
Clone https://github.com/momentmaker/pancakemaker if it isn't already here,
read SELF_HOSTING.md, and follow its "For AI agents" section.
Ask me before installing anything or creating anything that costs money.
```

**By hand:**

```bash
git clone https://github.com/momentmaker/pancakemaker.git
cd pancakemaker
npm install
npm run setup
```

Setup opens Cloudflare in your browser so you can log in. It asks for the email you'll sign in with, then creates and deploys everything. At the end it prints:

- your app address, for example `https://pancakemaker-1a2.pages.dev`
- a sign-in link and a code, valid for 60 minutes

Open the link and you're in.

## More devices and family members

- **Your phone or another computer:** on a device that's already signed in, open **Settings → Add a device**. On the new device, choose **Sign in**, enter your email, then the code.
- **Install it like an app:** open your app address in your phone's browser and choose **Add to Home Screen**.
- **A family member:** run `npm run sign-in-link -- their@email.com` and send them the link. They get their own separate ledger.

## Updating

```bash
git pull
npm run setup
```

Setup keeps your settings in `.selfhost.json` and only changes what's new. Your data and sign-ins stay as they are.

## Check that everything works

```bash
npm run doctor
```

Doctor checks the API, the database, the sign-in secret and the app, and tells you how to fix anything that fails.

## Optional: email sign-in

Email sign-in lets people get codes by email instead of from a signed-in device. You need your own domain and a [Resend](https://resend.com/) account with that domain verified.

```bash
RESEND_API_KEY=re_... npm run setup -- --with-email --email-from "Pancakemaker <signin@yourdomain.com>"
```

Run it in a terminal without `RESEND_API_KEY` set and setup asks for the key without showing it.

## Optional: your own domain

1. In the Cloudflare dashboard, open **Workers & Pages**, choose your Pages project, and add your domain under **Custom domains**. You can also add one to the Worker.
2. Tell setup the new addresses:

```bash
npm run setup -- --app-url https://money.yourdomain.com --api-url https://api.money.yourdomain.com
```

Leave out `--api-url` if you only added a domain for the app.

## Cost and limits

Cloudflare's free Workers plan covers personal and family use. As of December 2026 it includes 100,000 Worker requests a day, and for D1 5 million rows read a day, 100,000 rows written a day and 5 GB of storage. If a daily D1 limit is reached, sync pauses until midnight UTC. Your ledger keeps working on your devices in the meantime, because it lives in the browser. See [Cloudflare's pricing](https://developers.cloudflare.com/workers/platform/pricing/) for current numbers.

## Setup flags

| Flag                     | What it does                                          |
| ------------------------ | ----------------------------------------------------- |
| `--email <address>`      | The email for your first sign-in link                 |
| `--yes`                  | Accept defaults instead of asking                     |
| `--account-id <id>`      | Pick a Cloudflare account when your login has several |
| `--worker-name <name>`   | Worker name (default `pancakemaker-api`)              |
| `--database-name <name>` | D1 database name (default `pancakemaker`)             |
| `--pages-project <name>` | Pages project name (default `pancakemaker`)           |
| `--app-url <url>`        | Your own app address                                  |
| `--api-url <url>`        | Your own API address                                  |
| `--with-email`           | Turn on email sign-in                                 |
| `--email-from <address>` | Sender address for sign-in emails                     |
| `--use-existing`         | Reuse same-named resources from an earlier setup      |

## Troubleshooting

Start with `npm run doctor`.

| What you see                                         | What to do                                                                                                                                                    |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `You’re not logged in to Cloudflare`                 | Run `npx wrangler login`, then `npm run setup` again.                                                                                                         |
| `This Cloudflare account already has a …`            | If it's from an earlier Pancakemaker setup, add `--use-existing`. Otherwise choose other names with `--pages-project`, `--database-name` and `--worker-name`. |
| `Missing … Pass --…`                                 | Add the flag it names and run setup again.                                                                                                                    |
| The Worker deploy mentions a `workers.dev` subdomain | In the Cloudflare dashboard, open **Workers & Pages**, set up your `workers.dev` subdomain, then run setup again.                                             |
| `… isn’t answering yet`                              | New addresses can take a few minutes. Run `npm run doctor` later.                                                                                             |
| Doctor: `API accepts the app` failed                 | The app address changed, for example to a custom domain. Run `npm run setup -- --app-url https://…`.                                                          |
| Sign-in says the code expired                        | Codes from **Add a device** last 15 minutes, and links from `sign-in-link` last 60. Make a new one.                                                           |
| `Too many attempts. Request a new code.`             | Make a new code from **Add a device** or `npm run sign-in-link`.                                                                                              |
| Sync errors mentioning D1's free tier daily limit    | Wait until midnight UTC, or move to Cloudflare's Workers Paid plan.                                                                                           |

## Removing it

In the Cloudflare dashboard, delete the Worker and the Pages project under **Workers & Pages**, and the D1 database under **Storage & Databases → D1**. Then delete `.selfhost.json` from your copy of the repo. Your ledger stays in each browser until you clear it there.

## For AI agents

Follow these steps in order. Use the setup tool; don't run wrangler commands yourself to create or deploy resources.

1. Check for git (`git --version`) and Node 22 or later (`node --version`). If either is missing, ask the user before installing it with their package manager.
2. If the repo isn't cloned yet, clone `https://github.com/momentmaker/pancakemaker.git`. If it is, run `git pull`. Then run `npm install`.
3. Run `npx wrangler whoami`. If it says you're not logged in, run `npx wrangler login`, which opens a browser for the user to approve. If your shell can't open a browser, ask the user to run `npx wrangler login` themselves and tell you when it's done.
4. If `.selfhost.json` doesn't exist, ask the user exactly two things: the email they'll sign in with, and whether they want email sign-in (default no; it needs their own domain and a Resend account). Don't ask about anything else. The defaults are fine.
5. Run `npm run setup -- --yes --email <their email>`. If setup reports several Cloudflare accounts, show them to the user, ask which one, and run it again with `--account-id <id>`. If setup says resources with the same names already exist, ask the user whether they're from an earlier Pancakemaker setup. If yes, add `--use-existing`. If not, ask for other names.
6. Run `npm run doctor`. Fix each failure using the fix it prints, then run doctor again until it passes. A brand-new app address can take a few minutes to start answering, so wait and retry before treating that as a failure.
7. Give the user their app address, the sign-in link from setup, how to install it on their phone (open the address, then Add to Home Screen), and how to add devices (Settings → Add a device).

Hard rules:

- Never edit `workers/api/wrangler.toml` or any source file to get setup working. If setup fails in a way doctor doesn't explain, stop and show the user the error.
- Never print, log or commit secrets, including the Resend key and the sign-in secret.
- Never run `npm login`. It signs in to the npm registry and has nothing to do with Pancakemaker.
- Never create paid resources or upgrade the user's Cloudflare plan without asking.
````

- [ ] **Step 3: Write the `/self-host` command**

`.claude/commands/self-host.md`:

```markdown
You are setting up or updating the user's own copy of Pancakemaker on their Cloudflare account.

1. If this folder is already the pancakemaker repo, run `git pull` first so the update includes the latest release.
2. Read `SELF_HOSTING.md` and follow its "For AI agents" section step by step.
3. If `.selfhost.json` already exists, this is an update: skip the two questions in step 4 of the runbook and run `npm run setup -- --yes`.
4. Finish with `npm run doctor` passing, then tell the user their app address and anything that changed.
```

- [ ] **Step 4: Update the README**

Keep everything from the top of `README.md` through the end of the **Features** section unchanged, except the opening paragraph. Add this sentence to the end of that paragraph (the one that ends "…if you want to use the same ledger on multiple devices."):

```markdown
Or run your own copy on your free Cloudflare account.
```

Insert this section directly after **Features**:

````markdown
## Run your own Pancakemaker

You can run a private copy on your own free Cloudflare account, with your own app address, sync server and database. Nothing goes through pancakemaker.com, and you don't need a domain or an email service.

**Ask your AI agent.** Paste this into Claude Code, Codex, Cursor or a similar tool:

```
Set up my own Pancakemaker on my Cloudflare account.
Clone https://github.com/momentmaker/pancakemaker if it isn't already here,
read SELF_HOSTING.md, and follow its "For AI agents" section.
Ask me before installing anything or creating anything that costs money.
```

**Or run three commands.** You need git, Node 22 and a free Cloudflare account.

```bash
git clone https://github.com/momentmaker/pancakemaker.git
cd pancakemaker && npm install
npm run setup
```

Setup logs you in to Cloudflare in your browser, creates everything and prints a sign-in link. Run `npm run doctor` to check on it, and `git pull && npm run setup` to update. [SELF_HOSTING.md](SELF_HOSTING.md) covers adding devices and family members, email sign-in, custom domains, costs and troubleshooting.
````

Keep **Tech Stack** unchanged. Replace everything from `## Project Structure` through the end of `### Running specific workspace tests` (including its code block) with:

````markdown
## Development

### Prerequisites

- Node.js 22, the version used in CI
- npm 10 or later

### Get started

```bash
git clone https://github.com/momentmaker/pancakemaker.git
cd pancakemaker
npm install
npm run build
npm run dev
```

`npm run dev` starts the Vite dev server at `http://localhost:5173` and the Wrangler dev server at `http://localhost:8787`. The frontend works fully offline without the API; sync needs the backend.

Run the tests with `npm run test`, or one workspace at a time:

```bash
npm run test -w @pancakemaker/web
npm run test -w @pancakemaker/api
npm run test -w @pancakemaker/shared
npm run test -w @pancakemaker/selfhost
```

### Project structure

```
pancakemaker/
├── apps/
│   └── web/                  # React PWA frontend
│       └── src/
│           ├── components/   # Reusable UI
│           ├── db/           # SQLite queries, migrations, database interface
│           ├── demo/         # Demo personas and sample data
│           ├── hooks/        # React hooks
│           ├── lib/          # Utilities (export, import, formatting)
│           ├── sync/         # Sync engine, API client, SyncContext
│           └── views/        # Page components
├── workers/
│   └── api/                  # Cloudflare Worker backend
│       ├── migrations/       # D1 migrations
│       └── src/
│           ├── index.ts      # Hono app
│           ├── routes/       # auth, sync, currency
│           ├── lib/          # JWT, email, sign-in codes
│           └── middleware/   # JWT auth middleware
├── packages/
│   ├── shared/               # Shared types, Zod schemas, constants, sign-in codes
│   └── selfhost/             # npm run setup, doctor and sign-in-link
├── SELF_HOSTING.md
├── turbo.json
└── package.json
```

### Workflow

1. Fork the repo and create a feature branch
2. Make changes and write tests
3. Run the full test suite: `npm run test`
4. Format code: `npm run format`
5. Commit with a clear message explaining "why"
6. Open a pull request

### Code style

- **Formatting:** Prettier with single quotes, no semicolons and trailing commas. Run `npm run format` before committing.
- **TypeScript:** strict mode. No `any` without justification. Prefer `unknown` over `any`.
- **Testing:** Vitest with BDD-style comments (`#given`, `#when`, `#then`). Test behavior, not implementation.
- **Naming:** PascalCase for types and components, camelCase for functions and variables, kebab-case for files.

### Database migrations

The browser database and the D1 database each have versioned migrations that are **immutable once applied**.

- **Never** modify an existing migration
- **Always** add a new migration with the next version number
- Use `IF NOT EXISTS` / `IF EXISTS` for idempotency where possible
- Test that queries work against the migrated schema (FK constraints validate at statement preparation time with `PRAGMA foreign_keys=ON`)

### Architecture guidelines

- Composition over inheritance
- Single responsibility per function
- Explicit data flow, with no singletons or global state
- Test-driven when possible: write the test first
- Match existing patterns: find 3 similar examples in the codebase before implementing
````

The old `## Prerequisites`, `## Getting Started`, `## Self-Hosting` and `## Contributing` sections are replaced by the block above. Keep `## License` at the end.

- [ ] **Step 5: Add the llms.txt entry**

In `apps/web/public/llms.txt`, under `## Guides`, after the Project README line, add:

```markdown
- [Self-hosting guide](https://raw.githubusercontent.com/momentmaker/pancakemaker/main/SELF_HOSTING.md) — Run your own copy of Pancakemaker on your Cloudflare account.
```

- [ ] **Step 6: Check the docs against the code**

Run: `grep -o -- '--[a-z-]*' SELF_HOSTING.md | sort -u` and compare the list with the option names in `packages/selfhost/src/args.ts`.
Expected: every flag in the docs exists in `args.ts`. `--version`, used in step 1 of the agent runbook, belongs to git and node and is the only exception.

Run: `npx prettier --check .`
Expected: passes. If prettier reformats the tables, accept its output.

- [ ] **Step 7: Commit, push and open PR 3**

```bash
git add SELF_HOSTING.md README.md .claude/commands/self-host.md apps/web/public/llms.txt
git commit -m "$(cat <<'EOF'
docs: add self-hosting guide, agent prompt and /self-host command

Privacy-minded users, many of them not developers, can now run their own
copy by pasting one prompt into an AI agent or running three commands.

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>
EOF
)"
git push -u origin docs/self-hosting
gh pr create --title "Docs: run your own Pancakemaker" --body "$(cat <<'EOF'
## Summary

- `SELF_HOSTING.md`: setup, devices and family, updating, optional email and custom domain, cost and limits, troubleshooting, and a runbook for AI agents.
- README: a "Run your own Pancakemaker" section with a copy-paste agent prompt, plus one merged Development section. The outdated manual self-hosting steps are removed.
- `.claude/commands/self-host.md` for Claude Code users.
- `llms.txt` links the self-hosting guide.

Every command in the docs was run during the PR 2 end-to-end test.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
EOF
)"
gh pr checks --watch
```

Report the PR URL and the CI result to the user. Don't merge.
