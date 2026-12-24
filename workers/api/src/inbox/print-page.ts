import { detectContentType } from '../lib/receipt-files.js'
import { day, take } from '../lib/scan-usage.js'
import type { InboxBindings } from './setup.js'

const SCOPE = 'inbox-pdfs'
const PDFS_PER_DAY = 300
const PDFS_PER_PERSON = 50

/** Counts failed tries too, so that an email that can’t be printed doesn’t use up the browser. */
export async function printPage(
  env: InboxBindings,
  userId: string,
  html: string,
  now: Date,
): Promise<ArrayBuffer> {
  const today = day(now)
  const isAllowed =
    (await take(env.DB, `${SCOPE}:${userId}`, today, PDFS_PER_PERSON)) &&
    (await take(env.DB, SCOPE, today, PDFS_PER_DAY))
  if (!isAllowed) {
    throw new Error('Inbox: today’s PDFs are used up')
  }
  const answer = await env.BROWSER.quickAction('pdf', {
    html,
    setJavaScriptEnabled: false,
    allowRequestPattern: ['/^data:/'],
    cacheTTL: 0,
    gotoOptions: { waitUntil: 'load', timeout: 20_000 },
    pdfOptions: {
      format: 'a4',
      printBackground: true,
      margin: { top: '12mm', right: '12mm', bottom: '12mm', left: '12mm' },
    },
  })
  const pdf = await answer.arrayBuffer()
  if (!answer.ok || detectContentType(new Uint8Array(pdf)) !== 'application/pdf') {
    throw new Error(`Inbox: the browser answered ${answer.status} without a PDF`)
  }
  return pdf
}
