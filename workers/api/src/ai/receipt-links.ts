import { sign, verify } from 'hono/jwt'
import type { AiBindings } from './setup.js'

const LINK_MINUTES = 15
const PURPOSE = 'receipt-link'

export interface LinkedReceipt {
  userId: string
  receiptId: string
}

// Its own key, so a link never passes for a sign-in token, or the other way around.
const linkKey = (jwtSecret: string): string => `${jwtSecret}:${PURPOSE}`

export async function makeReceiptLink(
  env: Pick<AiBindings, 'API_URL' | 'JWT_SECRET'>,
  { userId, receiptId }: LinkedReceipt,
): Promise<string> {
  const exp = Math.floor(Date.now() / 1000) + LINK_MINUTES * 60
  const claims = { purpose: PURPOSE, sub: userId, receipt: receiptId, exp }
  return `${env.API_URL}/ai/files/${await sign(claims, linkKey(env.JWT_SECRET), 'HS256')}`
}

export async function readReceiptLink(
  jwtSecret: string,
  token: string,
): Promise<LinkedReceipt | null> {
  const claims = await verify(token, linkKey(jwtSecret), 'HS256').catch(() => null)
  if (claims?.purpose !== PURPOSE) return null
  const { sub, receipt } = claims
  return typeof sub === 'string' && typeof receipt === 'string'
    ? { userId: sub, receiptId: receipt }
    : null
}
