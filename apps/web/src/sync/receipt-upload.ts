import type { Database } from '@pancakemaker/ledger/interface'
import {
  changeReceipt,
  createReceipt,
  getReceipt,
  type ReceiptChange,
} from '@pancakemaker/ledger/receipts'
import { uploadReceiptFile } from './receipt-api.js'
import { waitingReceipts, type WaitingReceipt } from './waiting-receipts.js'

// 'full' is a newly recorded problem that also ends the pass.
type Outcome = 'uploaded' | 'discarded' | 'refused' | 'full' | 'skipped' | 'stop'

export interface UploadPass {
  uploaded: string[]
  refused: boolean
  createdDeleted: boolean
}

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
    let createdDeleted = false
    await db.transaction(async (tx) => {
      const created = await createReceipt(tx, userId, {
        id,
        expenseKey: file.expenseKey,
        contentType: file.contentType,
        byteSize: file.bytes.byteLength,
        addedAt: file.createdAt,
      })
      if (created && !waiting) {
        await changeReceipt(tx, userId, id, {
          expense_key: file.expenseKey,
          deleted_at: new Date().toISOString(),
        })
        createdDeleted = true
      }
    })
    if (!waiting) return createdDeleted ? 'discarded' : 'skipped'
    await waitingReceipts.remove(id)
    return 'uploaded'
  })
}

export interface DiscardedReceipt {
  file: WaitingReceipt | null
}

// Null when there was nothing to remove, so there is nothing to undo.
export function discardReceipt(
  db: Database,
  userId: string,
  id: string,
): Promise<DiscardedReceipt | null> {
  return oneAtATime(async () => {
    const row = await getReceipt(db, id)
    const live = row !== null && !row.deleted_at
    if (live) {
      await changeReceipt(db, userId, id, { deleted_at: new Date().toISOString() })
    }
    const file = await waitingReceipts.get(id)
    if (!file) return live ? { file: null } : null
    await waitingReceipts.remove(id)
    if (inFlight.has(id)) discarded.set(id, file)
    return { file }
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

function recordProblem(id: string, problem: string): Promise<boolean> {
  return oneAtATime(async () => {
    const waiting = await waitingReceipts.get(id)
    if (!waiting || waiting.problem === problem) return false
    await waitingReceipts.put({ ...waiting, problem })
    return true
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
  const recorded = await recordProblem(id, result.error)
  if (result.code === 'storage_full') return recorded ? 'full' : 'stop'
  return recorded ? 'refused' : 'skipped'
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
): Promise<UploadPass> {
  const pass: UploadPass = { uploaded: [], refused: false, createdDeleted: false }
  const send = async (id: string): Promise<Outcome> => {
    const outcome = await sendOnce(db, userId, id)
    if (outcome === 'refused' || outcome === 'full') pass.refused = true
    if (outcome === 'discarded') pass.createdDeleted = true
    return outcome
  }
  for (const { id } of await waitingReceipts.list(userId)) {
    if (options.only && id !== options.only) continue
    // Read again: another pass may have recorded a problem since the list was made.
    if (!options.retry && (await waitingReceipts.get(id))?.problem) continue
    const joined = inFlight.has(id)
    let outcome = await send(id)
    // A retry must not inherit the failure of an upload that started before it.
    if (options.retry && joined && outcome !== 'uploaded') outcome = await send(id)
    if (outcome === 'uploaded') pass.uploaded.push(id)
    if (outcome === 'stop' || outcome === 'full') break
  }
  return pass
}
