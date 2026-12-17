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
