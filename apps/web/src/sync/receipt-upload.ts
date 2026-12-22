import type { Database } from '../db/interface.js'
import { changeReceipt, createReceipt, getReceipt, type ReceiptChange } from '../db/receipts.js'
import { uploadReceiptFile } from './receipt-api.js'
import { waitingReceipts, type WaitingReceipt } from './waiting-receipts.js'

type Outcome = 'uploaded' | 'skipped' | 'stop'

let queue: Promise<unknown> = Promise.resolve()
const inFlight = new Map<string, Promise<Outcome>>()
// Files removed while their upload was on its way, so that it can still record the row
// as deleted. Without a row the server would never erase the file.
const discarded = new Map<string, WaitingReceipt>()

// Finishing or refusing an upload and linking a receipt all read then write the
// same file record. Running them one at a time keeps each from losing another's change.
function oneAtATime<T>(action: () => Promise<T>): Promise<T> {
  const next = queue.then(action, action)
  queue = next.catch(() => undefined)
  return next
}

function finishUpload(db: Database, userId: string, id: string): Promise<Outcome> {
  return oneAtATime(async () => {
    const waiting = await waitingReceipts.get(id)
    const file = waiting ?? discarded.get(id)
    if (!file) return 'skipped'
    await db.transaction(async (tx) => {
      const created = await createReceipt(tx, userId, {
        id,
        expenseKey: file.expenseKey,
        contentType: file.contentType,
        byteSize: file.bytes.byteLength,
      })
      if (created && !waiting) {
        await changeReceipt(tx, userId, id, {
          expense_key: file.expenseKey,
          deleted_at: new Date().toISOString(),
        })
      }
    })
    if (!waiting) return 'skipped'
    await waitingReceipts.remove(id)
    return 'uploaded'
  })
}

export function discardReceipt(
  db: Database,
  userId: string,
  id: string,
): Promise<WaitingReceipt | null> {
  return oneAtATime(async () => {
    const row = await getReceipt(db, id)
    if (row && !row.deleted_at) {
      await changeReceipt(db, userId, id, { deleted_at: new Date().toISOString() })
    }
    const file = await waitingReceipts.get(id)
    if (!file) return null
    await waitingReceipts.remove(id)
    if (inFlight.has(id)) discarded.set(id, file)
    return file
  })
}

export function restoreReceipt(
  db: Database,
  userId: string,
  id: string,
  file: WaitingReceipt | null,
): Promise<void> {
  return oneAtATime(async () => {
    discarded.delete(id)
    if (await getReceipt(db, id)) {
      await changeReceipt(db, userId, id, { deleted_at: null })
    } else if (file) {
      await waitingReceipts.put(file)
    }
  })
}

function recordProblem(id: string, problem: string): Promise<void> {
  return oneAtATime(async () => {
    const waiting = await waitingReceipts.get(id)
    if (waiting) await waitingReceipts.put({ ...waiting, problem })
  })
}

export function linkReceipt(
  db: Database,
  userId: string,
  id: string,
  expenseKey: string | null,
  details: ReceiptChange = {},
): Promise<void> {
  return oneAtATime(async () => {
    if (await getReceipt(db, id)) {
      await changeReceipt(db, userId, id, { ...details, expense_key: expenseKey })
      return
    }
    const waiting = await waitingReceipts.get(id)
    if (waiting) await waitingReceipts.put({ ...waiting, expenseKey })
  })
}

function needsUser(status: number | undefined, code: string | undefined): boolean {
  return status !== undefined && [409, 413, 415].includes(status) && code !== undefined
}

async function sendWaiting(db: Database, userId: string, id: string): Promise<Outcome> {
  const receipt = await waitingReceipts.get(id)
  if (!receipt) return 'skipped'
  const result = await uploadReceiptFile(id, receipt.contentType, receipt.bytes)
  if (result.success) return finishUpload(db, userId, id)
  if (!needsUser(result.status, result.code)) return 'stop'
  await recordProblem(id, result.error)
  return result.code === 'storage_full' ? 'stop' : 'skipped'
}

function sendOnce(db: Database, userId: string, id: string): Promise<Outcome> {
  const current = inFlight.get(id)
  if (current) return current
  const sending = sendWaiting(db, userId, id).finally(() => {
    inFlight.delete(id)
    discarded.delete(id)
  })
  inFlight.set(id, sending)
  return sending
}

export async function uploadWaitingReceipts(
  db: Database,
  userId: string,
  options: { only?: string; retry?: boolean } = {},
): Promise<string[]> {
  const uploaded: string[] = []
  for (const { id } of await waitingReceipts.list(userId)) {
    if (options.only && id !== options.only) continue
    // Read again: another pass may have recorded a problem since the list was made.
    if (!options.retry && (await waitingReceipts.get(id))?.problem) continue
    const joined = inFlight.has(id)
    let outcome = await sendOnce(db, userId, id)
    // A retry must not inherit the failure of an upload that started before it.
    if (options.retry && joined && outcome !== 'uploaded') {
      outcome = await sendOnce(db, userId, id)
    }
    if (outcome === 'uploaded') uploaded.push(id)
    if (outcome === 'stop') break
  }
  return uploaded
}
