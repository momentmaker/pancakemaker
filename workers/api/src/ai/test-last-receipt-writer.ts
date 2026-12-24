import { EXPENSE_KEY_SQL } from '@pancakemaker/ledger/expense-key'
import type { Database } from '@pancakemaker/ledger/interface'
import type { UndoFaults } from './test-last-writer.js'
import type { KeptChange } from './undo.js'

interface SeenReceipt {
  deleted: number
  expense_key: string | null
  vendor: string | null
  receipt_date: string | null
  total: number | null
  currency: string | null
}

interface Seen {
  receipts: Map<string, SeenReceipt>
  categoryOf: Map<string, string> // by the key of each expense, also deleted ones
  liveKeys: Set<string>
  categories: Set<string>
}

const FIELDS = ['deleted', 'expense_key', 'vendor', 'receipt_date', 'total', 'currency'] as const

type Field = (typeof FIELDS)[number]
type Values = Record<Field, { value: unknown; by: string }[]> // 'person' or a batch, newest last

interface BatchedReceipt {
  // The ones not undone yet. One that was removed with its expense has the key of that.
  changes: {
    before: SeenReceipt | undefined
    after: SeenReceipt
    withExpense: string | null
    isFromGoneExpense: boolean
  }[]
  isTouchedByOthers: boolean
}

/** Expenses that a batch added and that its undo kept, for more than a receipt. */
export interface KeptAdditions {
  surely: ReadonlySet<string>
  maybe: ReadonlySet<string> // someone else wrote to it, which can also be only a receipt
}

export interface LastReceiptWriter {
  wrote: (batch?: string) => Promise<void>
  aiUndid: (batch: string, kept: KeptChange[], additions: KeptAdditions) => Promise<UndoFaults>
}

async function readSeen(db: Database): Promise<Seen> {
  const receipts = await db.query<SeenReceipt & { id: string }>(
    `SELECT id, deleted_at IS NOT NULL AS deleted, expense_key, vendor, receipt_date, total, currency
     FROM receipts`,
  )
  const expenses = await db.query<{ key: string; category_id: string; deleted_at: string | null }>(
    `SELECT ${EXPENSE_KEY_SQL} AS key, e.category_id, e.deleted_at FROM expenses e`,
  )
  const categories = await db.query<{ id: string }>('SELECT id FROM categories')
  const live = expenses.filter(({ deleted_at }) => deleted_at === null)
  return {
    receipts: new Map(receipts.map(({ id, ...receipt }) => [id, receipt])),
    categoryOf: new Map(expenses.map(({ key, category_id }) => [key, category_id])),
    liveKeys: new Set(live.map(({ key }) => key)),
    categories: new Set(categories.map(({ id }) => id)),
  }
}

const differences = (a: SeenReceipt | undefined, b: SeenReceipt): Field[] =>
  FIELDS.filter((field) => !a || a[field] !== b[field])

/**
 * Keeps track of who changed each receipt last, like trackLastWriter does for expenses. It also
 * tells the batches apart, because an undo may not change what a later batch did either.
 */
export async function trackLastReceiptWriter(db: Database): Promise<LastReceiptWriter> {
  let seen: Seen = {
    receipts: new Map(),
    categoryOf: new Map(),
    liveKeys: new Set(),
    categories: new Set(),
  }
  const written = new Map<string, Values>()
  const batches = new Map<string, Map<string, BatchedReceipt>>()

  function batchOf(id: string): Map<string, BatchedReceipt> {
    const batch = batches.get(id) ?? new Map<string, BatchedReceipt>()
    batches.set(id, batch)
    return batch
  }

  function touch(id: string, byBatch?: string): void {
    for (const [batchId, receipts] of batches) {
      const batched = receipts.get(id)
      if (batched && batchId !== byBatch) batched.isTouchedByOthers = true
    }
  }

  function addToBatch(batch: string, id: string, after: SeenReceipt, now: Seen): void {
    const before = seen.receipts.get(id)
    const key = after.expense_key
    const wentWithExpense =
      before?.deleted === 0 &&
      after.deleted === 1 &&
      key !== null &&
      seen.liveKeys.has(key) &&
      !now.liveKeys.has(key)
    const batched = batchOf(batch).get(id) ?? { changes: [], isTouchedByOthers: false }
    const keyBefore = before?.expense_key ?? null
    batched.changes.push({
      before,
      after,
      withExpense: wentWithExpense ? key : null,
      isFromGoneExpense: keyBefore !== null && !seen.liveKeys.has(keyBefore),
    })
    batchOf(batch).set(id, batched)
  }

  async function wrote(batch?: string): Promise<void> {
    const now = await readSeen(db)
    for (const [id, receipt] of now.receipts) {
      const changed = differences(seen.receipts.get(id), receipt)
      if (changed.length === 0) continue
      const values =
        written.get(id) ??
        (Object.fromEntries(FIELDS.map((field) => [field, []])) as unknown as Values)
      written.set(id, values)
      for (const field of changed) {
        values[field].push({ value: receipt[field], by: batch ?? 'person' })
      }
      touch(id, batch)
      if (batch) addToBatch(batch, id, receipt, now)
    }
    seen = now
  }

  // When it was set back to exactly what the batch had left, an undo can't tell.
  function isSetBack(was: SeenReceipt, batched: BatchedReceipt | undefined): boolean {
    const left = batched?.changes.at(-1)?.after
    if (!left || !batched.isTouchedByOthers) return false
    return differences(left, was).length === 0
  }

  function wentWithCategory(key: string, now: Seen): boolean {
    const category = seen.categoryOf.get(key)
    if (category === undefined || seen.liveKeys.has(key)) return false
    return !now.categoryOf.has(key) || !now.categories.has(category)
  }

  function mayChange(
    field: Field,
    was: SeenReceipt,
    { batch, id, now }: { batch: string; id: string; now: Seen },
  ): boolean {
    const { by } = written.get(id)![field].at(-1)!
    const batched = batchOf(batch).get(id)
    if (by === batch) return true
    if (by === 'person' && isSetBack(was, batched)) return true
    const receipt = now.receipts.get(id)!
    const comesBack = was.deleted === 1 && receipt.deleted === 0
    if (field === 'expense_key') {
      const key = was.expense_key ?? ''
      if (receipt.expense_key !== null || now.liveKeys.has(key)) return false
      // The tray takes what the batch changed or removed when its expense is gone, and what was on
      // a deleted expense that goes for good, or loses its category, with an undone category.
      const isPutBack = comesBack || batched !== undefined
      return isPutBack || wentWithCategory(key, now)
    }
    // It comes back with an expense that the batch had deleted.
    const wentWith = batched?.changes.some(({ withExpense }) => withExpense === was.expense_key)
    return field === 'deleted' && comesBack && by === 'person' && wentWith === true
  }

  function findLost(batch: string, now: Seen): string[] {
    return [...seen.receipts].flatMap(([id, was]) => {
      const receipt = now.receipts.get(id)
      if (!receipt) return [`${id} is gone`]
      return differences(was, receipt)
        .filter((field) => !mayChange(field, was, { batch, id, now }))
        .map((field) => `receipt ${id} ${field}: ${was[field]} -> ${receipt[field]}`)
    })
  }

  // Its expense is still deleted, because the undo kept that.
  const isWaitingForExpense = ({ changes }: BatchedReceipt, now: Seen): boolean =>
    changes.some(({ withExpense }) => withExpense !== null && !now.liveKeys.has(withExpense))

  function isBack(
    { before, isFromGoneExpense }: BatchedReceipt['changes'][number],
    receipt: SeenReceipt,
    now: Seen,
  ): boolean {
    if (!before) return receipt.deleted === 1
    const keepsKey = isFromGoneExpense || now.liveKeys.has(before.expense_key ?? '')
    const key = keepsKey ? before.expense_key : null
    return differences({ ...before, expense_key: key }, receipt).length === 0
  }

  function findLeftBehind(batch: string, now: Seen, keptIds: Set<string>): string[] {
    return [...batchOf(batch)]
      .filter(([id, batched]) => !keptIds.has(id) && !batched.isTouchedByOthers)
      .filter(([, batched]) => !isWaitingForExpense(batched, now))
      .filter(([id, { changes }]) => !isBack(changes[0], now.receipts.get(id)!, now))
      .map(([id, { changes }]) => `receipt ${id} should be ${JSON.stringify(changes[0].before)}`)
  }

  function takenOffKept(batch: string, now: Seen, { surely }: KeptAdditions): string[] {
    return [...batchOf(batch)]
      .filter(([id, { changes }]) => {
        const was = seen.receipts.get(id)!
        const isAdded = changes[0].before === undefined && was.deleted === 0
        return isAdded && surely.has(was.expense_key ?? '') && now.receipts.get(id)!.deleted === 1
      })
      .map(([id]) => `receipt ${id} was removed from an expense that was kept`)
  }

  function isTrue(
    batch: string,
    { id, reason }: KeptChange,
    now: Seen,
    { maybe }: KeptAdditions,
  ): boolean {
    const batched = batchOf(batch).get(id)
    const receipt = now.receipts.get(id)
    const isLive = receipt?.deleted === 0
    if (!batched) return false
    if (reason === 'Its expense was kept') {
      const isSame = isLive && differences(seen.receipts.get(id), receipt).length === 0
      const isAdded = batched.changes[0].before === undefined
      return isSame && isAdded && maybe.has(receipt.expense_key ?? '')
    }
    if (reason === 'It was changed later') return isLive && batched.isTouchedByOthers
    if (reason !== 'It was deleted later') return false
    return !isLive && (batched.isTouchedByOthers || isWaitingForExpense(batched, now))
  }

  // A value that comes back belongs to whoever wrote it. That isn't the batch, once all of it is
  // undone.
  function goBack(id: string, receipt: SeenReceipt, batch: string, isKept: boolean): void {
    const values = written.get(id)!
    for (const field of FIELDS) {
      const byOthers = values[field].filter(({ by }) => by !== batch)
      if (!isKept && byOthers.some(({ value }) => value === receipt[field])) {
        values[field] = byOthers
      }
      const last = values[field].map(({ value }) => value).lastIndexOf(receipt[field])
      if (last === -1) values[field].push({ value: receipt[field], by: batch })
      else values[field].length = last + 1
    }
  }

  async function aiUndid(
    batch: string,
    kept: KeptChange[],
    additions: KeptAdditions,
  ): Promise<UndoFaults> {
    const now = await readSeen(db)
    const keptReceipts = kept.filter(({ type }) => type === 'receipt')
    const keptIds = new Set(keptReceipts.map(({ id }) => id))
    const faults: UndoFaults = {
      lost: [...findLost(batch, now), ...takenOffKept(batch, now, additions)],
      leftBehind: findLeftBehind(batch, now, keptIds),
      wronglyKept: keptReceipts
        .filter((change) => !isTrue(batch, change, now, additions))
        .map(({ id, reason }) => `receipt ${id}: ${reason}`),
    }
    const undone = new Set<string>()
    for (const [id, batched] of batchOf(batch)) {
      if (keptIds.has(id) || isWaitingForExpense(batched, now)) continue
      undone.add(id)
      batchOf(batch).delete(id)
    }
    for (const [id, was] of seen.receipts) {
      const receipt = now.receipts.get(id)
      if (!receipt) continue
      const isSame = differences(was, receipt).length === 0
      if (!isSame) touch(id, batch)
      // A receipt that the batch moved away and back looks the same after the undo.
      if (!isSame || undone.has(id)) goBack(id, receipt, batch, keptIds.has(id))
    }
    seen = now
    return faults
  }

  await wrote()
  return { wrote, aiUndid }
}
