import type { Database } from '../db/interface.js'
import { changeReceipt, createReceipt, type ReceiptChange } from '../db/receipts.js'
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
    const created = await createReceipt(db, userId, {
      id,
      expenseKey: waiting.expenseKey,
      contentType: waiting.contentType,
      byteSize: waiting.bytes.byteLength,
    })
    if (!created && waiting.expenseKey) {
      await changeReceipt(db, userId, id, { expense_key: waiting.expenseKey })
    }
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
    const waiting = await waitingReceipts.get(id)
    if (waiting) await waitingReceipts.put({ ...waiting, expenseKey })
    else await changeReceipt(db, userId, id, { ...details, expense_key: expenseKey })
  })
}

function needsUser(status: number | undefined, code: string | undefined): boolean {
  return status !== undefined && [409, 413, 415].includes(status) && code !== undefined
}

export async function uploadWaitingReceipts(
  db: Database,
  userId: string,
  options: { only?: string; retry?: boolean } = {},
): Promise<string[]> {
  const uploaded: string[] = []
  for (const receipt of await waitingReceipts.list(userId)) {
    if (options.only && receipt.id !== options.only) continue
    if (receipt.problem && !options.retry) continue
    const result = await uploadReceiptFile(receipt.id, receipt.contentType, receipt.bytes)
    if (result.success) {
      await finishUpload(db, userId, receipt.id)
      uploaded.push(receipt.id)
      continue
    }
    if (!needsUser(result.status, result.code)) break
    await recordProblem(receipt.id, result.error)
    if (result.code === 'storage_full') break
  }
  return uploaded
}
