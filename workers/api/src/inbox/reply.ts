import type { Header } from 'postal-mime'
import { sendEmail } from '../lib/resend.js'
import type { Bindings } from '../types.js'
import { escapeHtml } from './escape-html.js'
import type { NotSaved, Problem } from './find-receipts.js'
import type { Saved } from './save-email.js'

export interface Reply {
  subject: string
  html: string
}

const PROBLEMS: Record<Problem, string> = {
  too_large: 'is larger than 5 MB',
  unreadable: 'can’t be read. Use a PDF, JPEG, PNG, WebP or HEIC file',
  too_many: 'is more than the 20 receipts one email can have',
  storage_full: 'doesn’t fit, because your receipt storage is full',
}
const NOTHING_FOUND = 'We found no PDF, picture or text in this email, so nothing was saved.'
const OVER_LIMIT =
  'You can send 50 emails in 24 hours. This one and any others until tomorrow aren’t saved, so please send them again then.'
const NOT_SAVED = 'Your receipts weren’t saved'
const AUTOMATIC_PRECEDENCE = /^\s*(?:bulk|junk|list|auto_reply)\b/i
const SENT_BY_A_PERSON = /^\s*no\b/i

const paragraph = (text: string): string => `<p>${escapeHtml(text)}</p>`

const listItem = ({ name, problem }: NotSaved): string =>
  `<li>${escapeHtml(`${name} ${PROBLEMS[problem]}`)}</li>`

function contentFor(result: Saved | 'over_limit'): Reply | null {
  if (result === 'over_limit') return { subject: NOT_SAVED, html: paragraph(OVER_LIMIT) }
  const { saved, notSaved } = result
  if (notSaved.length === 0) {
    return saved > 0 ? null : { subject: 'No receipt found', html: paragraph(NOTHING_FOUND) }
  }
  const inReview = `${saved} ${saved === 1 ? 'is' : 'are'} in Receipts to review. `
  return {
    subject: saved > 0 ? 'Some receipts weren’t saved' : NOT_SAVED,
    html: `${paragraph(`${saved > 0 ? inReview : ''}These weren’t saved:`)}<ul>${notSaved.map(listItem).join('')}</ul>`,
  }
}

/** Null when everything was saved, because the person sees that in the app. */
export function replyFor(emailSubject: string | null, result: Saved | 'over_limit'): Reply | null {
  const content = contentFor(result)
  if (!content || !emailSubject) return content
  return { ...content, html: paragraph(`About “${emailSubject}”`) + content.html }
}

/** Answering one of these could start an endless exchange between two servers. */
export function isAutomatic(headers: Header[], envelopeSender: string): boolean {
  if (!envelopeSender) return true
  return headers.some(
    ({ key, value }) =>
      (key === 'auto-submitted' && !SENT_BY_A_PERSON.test(value)) ||
      (key === 'precedence' && AUTOMATIC_PRECEDENCE.test(value)),
  )
}

function logUnsent(error: string): void {
  console.error('Inbox: the reply wasn’t sent', { error })
}

/** Never throws: the receipts are saved, and another try would find nothing to do. */
export async function sendReply(env: Bindings, to: string, reply: Reply): Promise<void> {
  const { RESEND_API_KEY: apiKey, EMAIL_FROM: from } = env
  if (!apiKey || !from) return logUnsent('not_set_up')
  try {
    await sendEmail({ apiKey, from, to, ...reply })
  } catch (error) {
    logUnsent(error instanceof Error ? error.name : 'unknown')
  }
}
