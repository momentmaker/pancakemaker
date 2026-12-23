import { sign, verify } from 'hono/jwt'
import type { AiBindings } from './setup.js'

export const LINK_MINUTES = 15
const DOWNLOAD = 'receipt-link'
const UPLOAD = 'receipt-upload'

type Purpose = typeof DOWNLOAD | typeof UPLOAD
type LinkSettings = Pick<AiBindings, 'API_URL' | 'JWT_SECRET'>

export interface LinkedReceipt {
  userId: string
  receiptId: string
}

export interface UploadLink {
  userId: string
  connectionId: string
  expectedId: string
}

// A key for each purpose, so a link never passes for a sign-in token or for another kind of link.
const linkKey = (jwtSecret: string, purpose: Purpose): string => `${jwtSecret}:${purpose}`

function signLink(
  jwtSecret: string,
  purpose: Purpose,
  claims: Record<string, string>,
): Promise<string> {
  const exp = Math.floor(Date.now() / 1000) + LINK_MINUTES * 60
  return sign({ purpose, ...claims, exp }, linkKey(jwtSecret, purpose), 'HS256')
}

async function readLink(
  jwtSecret: string,
  purpose: Purpose,
  token: string,
): Promise<Record<string, unknown> | null> {
  const claims = await verify(token, linkKey(jwtSecret, purpose), 'HS256').catch(() => null)
  return claims?.purpose === purpose ? claims : null
}

export async function makeReceiptLink(
  env: LinkSettings,
  { userId, receiptId }: LinkedReceipt,
): Promise<string> {
  const token = await signLink(env.JWT_SECRET, DOWNLOAD, { sub: userId, receipt: receiptId })
  return `${env.API_URL}/ai/files/${token}`
}

export async function readReceiptLink(
  jwtSecret: string,
  token: string,
): Promise<LinkedReceipt | null> {
  const claims = await readLink(jwtSecret, DOWNLOAD, token)
  if (!claims) return null
  const { sub, receipt } = claims
  return typeof sub === 'string' && typeof receipt === 'string'
    ? { userId: sub, receiptId: receipt }
    : null
}

export async function makeUploadLink(
  env: LinkSettings,
  { userId, connectionId, expectedId }: UploadLink,
): Promise<string> {
  const token = await signLink(env.JWT_SECRET, UPLOAD, {
    sub: userId,
    connection: connectionId,
    expected: expectedId,
  })
  return `${env.API_URL}/ai/uploads/${token}`
}

export async function readUploadLink(jwtSecret: string, token: string): Promise<UploadLink | null> {
  const claims = await readLink(jwtSecret, UPLOAD, token)
  if (!claims) return null
  const { sub, connection, expected } = claims
  return typeof sub === 'string' && typeof connection === 'string' && typeof expected === 'string'
    ? { userId: sub, connectionId: connection, expectedId: expected }
    : null
}
