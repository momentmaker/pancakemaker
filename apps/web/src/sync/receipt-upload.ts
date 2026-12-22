import type { Database } from '../db/interface.js'
import { changeReceipt, createReceipt, getReceipt, type ReceiptChange } from '../db/receipts.js'
import { uploadReceiptFile } from './receipt-api.js'
import { waitingReceipts } from './waiting-receipts.js'

let queue: Promise<unknown> = Promise.resolve()

// Finishing or refusing an upload and linking a receipt all read then write the
// same file record. Running them one at a time keeps each from losing another's change.
function oneAtATime<T>(action: () => Promise<T>): Promise<T> {
  const next = queue.then(action, action)
  queue = next.catch(() => undefined)
  return next
}

function finishUpload(db: Database, userId: string, id: string): Promise<void> {
  return oneAtATime(async () => {
    const waiting = await waitingReceipts.get(id)
    if (!waiting) return
    await createReceipt(db, userId, {
      id,
      expenseKey: waiting.expenseKey,
      contentType: waiting.contentType,
      byteSize: waiting.bytes.byteLength,
    })
    await waitingReceipts.remove(id)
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

type Outcome = 'uploaded' | 'skipped' | 'stop'

async function sendWaiting(db: Database, userId: string, id: string): Promise<Outcome> {
  const receipt = await waitingReceipts.get(id)
  if (!receipt) return 'skipped'
  const result = await uploadReceiptFile(id, receipt.contentType, receipt.bytes)
  if (result.success) {
    await finishUpload(db, userId, id)
    return 'uploaded'
  }
  if (!needsUser(result.status, result.code)) return 'stop'
  await recordProblem(id, result.error)
  return result.code === 'storage_full' ? 'stop' : 'skipped'
}

const inFlight = new Map<string, Promise<Outcome>>()

function sendOnce(db: Database, userId: string, id: string): Promise<Outcome> {
  const current = inFlight.get(id)
  if (current) return current
  const sending = sendWaiting(db, userId, id).finally(() => inFlight.delete(id))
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
