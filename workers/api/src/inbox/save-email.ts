import { derivedId } from '@pancakemaker/ledger/derived-id'
import { newReceiptRow } from '@pancakemaker/ledger/receipts'
import type { Email } from 'postal-mime'
import { storeReceiptFile } from '../lib/receipt-store.js'
import { appendToLog, type LogEntry } from '../lib/sync-log.js'
import { subjectText } from './email-content.js'
import { findReceipts, type FoundReceipt, type NotSaved } from './find-receipts.js'
import { finishEmail, giveUpEmail } from './inbox-record.js'
import type { InboxBindings } from './setup.js'

export interface InboxEmail {
  id: string
  userId: string
  email: Email
}

export interface Saved {
  saved: number
  notSaved: NotSaved[]
}

// Another try can start after 10 minutes, and two must not store the same file at once.
const STORE_WITHIN_MS = 8 * 60 * 1000

/** Whether there was room for it. */
async function storeFile(
  env: InboxBindings,
  userId: string,
  { id, bytes, contentType }: FoundReceipt,
): Promise<boolean> {
  const refusal = await storeReceiptFile(env, { userId, id, bytes, contentType }, { replace: true })
  if (refusal && refusal.body.code !== 'storage_full') {
    throw new Error(`Inbox: storing a file failed with ${refusal.body.code}`)
  }
  return refusal === null
}

async function logEntry(
  { id, contentType, bytes }: FoundReceipt,
  description: string | null,
  now: string,
): Promise<LogEntry> {
  const byteSize = bytes.byteLength
  const row = newReceiptRow(
    { id, expenseKey: null, contentType, byteSize, details: { description } },
    now,
  )
  return {
    id: await derivedId(`inbox-entry:${id}`),
    table_name: 'receipts',
    record_id: id,
    action: 'create',
    payload: JSON.stringify(row),
    local_timestamp: now,
  }
}

async function cleanUp(
  env: InboxBindings,
  id: string,
  receipts: FoundReceipt[],
  now: Date,
): Promise<void> {
  try {
    const fileIds = receipts.map((receipt) => receipt.id)
    await giveUpEmail(env.DB, id, fileIds, now)
  } catch (error) {
    const name = error instanceof Error ? error.name : 'unknown'
    console.error('Inbox: cleaning up failed', { error: name })
  }
}

/** Saves every receipt that it can. After an error, another try starts over. "now" is its start. */
export async function saveEmail(
  env: InboxBindings,
  { id, userId, email }: InboxEmail,
  now: Date,
): Promise<Saved> {
  let receipts: FoundReceipt[] = []
  try {
    const found = await findReceipts(env, email, id, now)
    receipts = found.receipts
    const notSaved = [...found.notSaved]
    const saved: FoundReceipt[] = []
    for (const receipt of receipts) {
      if (Date.now() - now.getTime() > STORE_WITHIN_MS) throw new Error('Inbox: it took too long')
      if (await storeFile(env, userId, receipt)) saved.push(receipt)
      else notSaved.push({ name: receipt.name, problem: 'storage_full' })
    }
    const time = now.toISOString()
    const description = subjectText(email.subject)
    const entries = await Promise.all(saved.map((file) => logEntry(file, description, time)))
    await env.DB.batch([
      ...appendToLog(env.DB, userId, entries, time),
      finishEmail(env.DB, id, now),
    ])
    return { saved: saved.length, notSaved }
  } catch (error) {
    await cleanUp(env, id, receipts, now)
    throw error
  }
}
