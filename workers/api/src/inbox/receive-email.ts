import PostalMime from 'postal-mime'
import type { Bindings } from '../types.js'
import { emailId, subjectText } from './email-content.js'
import { startEmail } from './inbox-record.js'
import { isAutomatic, replyFor, sendReply } from './reply.js'
import { saveEmail } from './save-email.js'
import { headerBlock, provenSender } from './sender.js'
import { inboxIsSetUp } from './setup.js'

async function findAccount(db: D1Database, address: string): Promise<string | null> {
  const user = await db
    .prepare('SELECT id FROM users WHERE email = ?')
    .bind(address)
    .first<{ id: string }>()
  return user?.id ?? null
}

/**
 * Saves the receipts in an email from a person with an account. After an error, the sender's mail
 * service sends the email again.
 */
export async function receiveEmail(
  message: ForwardableEmailMessage,
  env: Bindings,
  now: Date,
): Promise<void> {
  if (!inboxIsSetUp(env)) {
    message.setReject('This address does not receive email')
    return
  }
  const raw = new Uint8Array(await new Response(message.raw).arrayBuffer())
  const { headers } = await PostalMime.parse(headerBlock(raw))
  const address = provenSender(headers)
  const userId = address && (await findAccount(env.DB, address))
  if (!address || !userId) {
    console.log('Inbox: email dropped', { reason: address ? 'no_account' : 'not_proven' })
    return
  }

  const email = await PostalMime.parse(raw)
  const id = await emailId(userId, email)
  const turn = await startEmail(env.DB, { id, userId }, now)
  if (turn === 'done' || turn === 'over_limit_told') return
  if (turn === 'busy') throw new Error('Inbox: this email is being worked on')

  const result = turn === 'over_limit' ? turn : await saveEmail(env, { id, userId, email }, now)
  const reply = replyFor(subjectText(email.subject), result)
  if (reply && !isAutomatic(headers, message.from)) await sendReply(env, address, reply)
}
