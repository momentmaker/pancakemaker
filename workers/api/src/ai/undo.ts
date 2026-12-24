import {
  getEditableExpense,
  removeExpense,
  resumeSeries,
  saveRecurrenceDay,
} from '@pancakemaker/ledger/expense-actions'
import {
  EXPENSE_KEY_SQL,
  expenseOccurrenceKey,
  type ExpenseOccurrence,
} from '@pancakemaker/ledger/expense-key'
import { logExpenseChange } from '@pancakemaker/ledger/expense-log'
import { deleteGroup } from '@pancakemaker/ledger/group-deletes'
import type { Database } from '@pancakemaker/ledger/interface'
import { restoreExpense, type ExpenseRow } from '@pancakemaker/ledger/queries'
import {
  changeReceipt,
  getReceipt,
  unlinkReceiptsFromExpenses,
  type ReceiptChange,
} from '@pancakemaker/ledger/receipts'
import { MAX_RECURRENCE_DAY } from '@pancakemaker/ledger/series-rules'
import { KEEP_DELETED_MS } from '../lib/receipt-cleanup.js'
import type { LogEntry } from '../lib/sync-log.js'
import type { StoredChange } from './batches.js'
import { countLaterCharges, type UndoneChange, type UndoneMove } from './later-charges.js'
import type { Person } from './ledger-copy.js'
import { overwriteExpense } from './overwrite-expense.js'
import { planChanges } from './plan-changes.js'
import { findExpenseByKey } from './reads.js'
import {
  changeKey,
  hasSameScan,
  isSameExpense,
  isSameReceipt,
  isSeriesChange,
  readCategory,
  readExpense,
  readReceipt,
  readSeries,
  RECORD_TYPES,
  type CategorySnapshot,
  type ExpenseSnapshot,
  type ReceiptSnapshot,
  type RecordType,
  type SeriesSnapshot,
} from './snapshots.js'

export interface KeptChange {
  type: RecordType
  id: string
  name: string // the description, the category's name or the receipt's vendor
  reason: string
}

export interface UndoResult {
  undone: number
  kept: KeptChange[]
  receipts_erased: number // removed over 30 days ago, so their files are gone
  later_charges: number // of a series, which still have values from before the undo
  stopped_waiting: number // receipt files that were expected and are refused from now on
}

export interface UndoPlan {
  result: Omit<UndoResult, 'stopped_waiting'>
  undone: number[]
  already_gone: number[] // nothing was left to put back
  entries: LogEntry[]
}

const CHANGED_LATER = 'It was changed later'
const SERIES_CHANGED_LATER = 'Its series was changed later'
const HAS_REVIEW = 'It has a review'
const HAD_RECEIPT = 'It has a receipt that was there before'
const DELETED_LATER = 'It was deleted later'
const OLD_PLACE_GONE = 'Its old category or panel was deleted'
const WENT_WITH_PLACE = 'It can’t be restored, because its category or panel was deleted'
const SERIES_STOPPED = 'It can’t be restored, because its series was stopped'
const EXPENSE_KEPT = 'Its expense was kept'
const HAS_EXPENSES = 'It has expenses'
const HAS_RESTORABLE_EXPENSES = 'It has deleted expenses that can still be restored'

type Step =
  | 'already_gone'
  | 'receipts_put_back' // the expense itself was already back
  | { kept: string; onlyForReceipt?: boolean }
  | { undo: () => Promise<unknown> }

/** What working out an undo needs from D1. */
export interface UndoContext {
  startedAt: string
  addedInBatch: ReadonlySet<string> // expenses and receipts
  // The newest change still in place that another batch made to each expense and receipt, by its
  // changeKey.
  changesInOtherBatches: ReadonlyMap<string, number>
  // The newest one still in place of each receipt that this batch removed too, by itself or with
  // its expense.
  removedInOtherBatches: ReadonlyMap<string, number>
  // Receipts that went with an expense, when an earlier undo took that deletion back. One that the
  // batch had added is only still there because it was kept, so it stays.
  receiptsOfUndoneDeletions: ReadonlySet<string>
  // Deleted expenses that undoing another batch can still restore. A category with one of them
  // stays, because deleting it would remove them for good.
  restorable: ReadonlySet<string>
}

interface Undoing extends Omit<UndoContext, 'restorable'> {
  tx: Database
  restorable: Set<string>
  userId: string
  now: Date
  erasedReceipts: Set<string>
  putInTray: Set<string> // receipts of this undo whose expense is gone
  broughtBack: Set<string> // receipts that the batch removed with an expense, and that came back
  staying: ReadonlySet<string> // receipts that the batch added, on an expense that is kept
}

// With the first expense of a series, its deleted charges go for good from every category.
async function deletedWith(db: Database, categories: string[]): Promise<ExpenseOccurrence[]> {
  return db.query<ExpenseOccurrence>(
    `WITH going AS (SELECT value FROM json_each(?))
     SELECT id, source_expense_id, date FROM expenses WHERE deleted_at IS NOT NULL AND (
       category_id IN going
       OR source_expense_id IN (SELECT id FROM expenses WHERE category_id IN going)
     )`,
    [JSON.stringify(categories)],
  )
}

/** The deleted expenses that would go for good with the categories a batch added. */
export async function deletedInAddedCategories(
  db: Database,
  changes: StoredChange[],
): Promise<string[]> {
  const categories = changes.filter(({ table }) => table === 'categories').map(({ id }) => id)
  if (categories.length === 0) return []
  return (await deletedWith(db, categories)).map((expense) => expense.id)
}

const NAME_COLUMNS = { expenses: 'description', categories: 'name', receipts: 'vendor' } as const

function storedName(change: StoredChange): string | null | undefined {
  if (change.table === 'categories') return change.after.name
  if (change.table === 'receipts') return (change.after ?? change.before)?.vendor
  return (change.after ?? change.before)?.description
}

async function currentName(tx: Database, change: StoredChange): Promise<string> {
  const { table, id } = change
  const [row] = await tx.query<{ name: string | null }>(
    `SELECT ${NAME_COLUMNS[table]} AS name FROM ${table} WHERE id = ?`,
    [id],
  )
  return (row ? row.name : storedName(change)) || RECORD_TYPES[table]
}

async function placeExists(tx: Database, place: ExpenseSnapshot): Promise<boolean> {
  const rows = await tx.query('SELECT 1 FROM categories c, panels p WHERE c.id = ? AND p.id = ?', [
    place.category_id,
    place.panel_id,
  ])
  return rows.length > 0
}

// The person had these values before, so the app's checks of a new edit don't apply.
function putBackValues(
  tx: Database,
  userId: string,
  id: string,
  { date, amount, currency, description, tags, ...place }: ExpenseSnapshot,
): Promise<void> {
  const { category_id: categoryId, panel_id: panelId } = place
  const values = { date, amount, currency, description, tags, categoryId, panelId }
  return overwriteExpense(tx, userId, id, values)
}

const isErased = ({ now }: Undoing, deletedAt: string): boolean =>
  deletedAt < new Date(now.getTime() - KEEP_DELETED_MS).toISOString()

// By ID, because the copy doesn't know the time at which the expense was deleted. A receipt that
// came back and was then removed from another expense, or by a later batch, didn't go with it.
async function restoreReceipts(
  undoing: Undoing,
  { id: expenseId, change_id }: StoredChange,
  ids: string[],
): Promise<{ restored: number }> {
  const { tx, userId, erasedReceipts, removedInOtherBatches } = undoing
  const removed = await tx.query<{ id: string; deleted_at: string }>(
    `SELECT id, deleted_at FROM receipts
     WHERE deleted_at IS NOT NULL AND id IN (SELECT value FROM json_each(?))
       AND expense_key = (SELECT ${EXPENSE_KEY_SQL} FROM expenses e WHERE e.id = ?)`,
    [JSON.stringify(ids), expenseId],
  )
  let restored = 0
  for (const { id, deleted_at } of removed) {
    if ((removedInOtherBatches.get(id) ?? 0) > change_id) continue
    if (isErased(undoing, deleted_at)) {
      erasedReceipts.add(id)
    } else {
      await changeReceipt(tx, userId, id, { deleted_at: null })
      restored += 1
    }
  }
  return { restored }
}

async function restore(
  undoing: Undoing,
  change: StoredChange,
  before: ExpenseSnapshot,
): Promise<void> {
  const { tx, userId } = undoing
  const { id } = change
  const restored = await restoreExpense(tx, id)
  await logExpenseChange(tx, userId, restored!)
  await restoreReceipts(undoing, change, before.receipts)
}

function hasReceiptsAsLeft(
  { erasedReceipts, staying }: Undoing,
  after: ExpenseSnapshot,
  current: ExpenseSnapshot,
): boolean {
  const left = after.receipts.filter((id) => !erasedReceipts.has(id) && !staying.has(id))
  const receipts = current.receipts.filter((id) => !staying.has(id))
  return isSameExpense({ ...current, receipts: left }, { ...current, receipts })
}

// The values alone don't show it: the person may have set them back to those of this change.
function isChangedByLaterBatch({ changesInOtherBatches }: Undoing, change: StoredChange): boolean {
  const key = changeKey(change.id, isSeriesChange(change))
  return (changesInOtherBatches.get(key) ?? 0) > change.change_id
}

async function undoAddition(
  undoing: Undoing,
  change: StoredChange,
  after: ExpenseSnapshot,
): Promise<Step> {
  const { tx, userId } = undoing
  const current = await readExpense(tx, change.id)
  const live = await getEditableExpense(tx, userId, change.id)
  if (!current || !live) return 'already_gone'
  const { receipts } = current
  const isAsAdded = isSameExpense({ ...after, receipts }, current)
  if (isChangedByLaterBatch(undoing, change) || !isAsAdded) return { kept: CHANGED_LATER }
  // An AI can't review an expense, and the receipts of this batch are already undone, or stay with
  // it. An expense that was added again can come back with those of the person.
  const isReviewed = [live.buy_again, live.planned_uses, live.actual_uses].some(
    (answer) => answer !== null,
  )
  if (!hasReceiptsAsLeft(undoing, after, current)) {
    return { kept: CHANGED_LATER, onlyForReceipt: !isReviewed }
  }
  if (isReviewed) return { kept: HAS_REVIEW }
  if (receipts.length > 0) return { kept: HAD_RECEIPT, onlyForReceipt: true }
  return { undo: () => removeExpense(tx, userId, live) }
}

async function undoEdit(
  undoing: Undoing,
  change: StoredChange,
  before: ExpenseSnapshot,
  after: ExpenseSnapshot,
): Promise<Step> {
  const { tx, userId } = undoing
  const current = await readExpense(tx, change.id)
  if (!current) return { kept: DELETED_LATER }
  // An edit doesn't touch receipts, and a file can arrive between two batches.
  const { receipts } = current
  const isAsEdited = isSameExpense({ ...after, receipts }, current)
  if (isChangedByLaterBatch(undoing, change) || !isAsEdited) return { kept: CHANGED_LATER }
  if (!(await placeExists(tx, before))) return { kept: OLD_PLACE_GONE }
  return { undo: () => putBackValues(tx, userId, change.id, before) }
}

async function putBackSeries(
  tx: Database,
  userId: string,
  id: string,
  before: SeriesSnapshot,
  after: SeriesSnapshot,
): Promise<void> {
  if (before.day !== after.day) {
    await saveRecurrenceDay(tx, userId, id, before.day <= MAX_RECURRENCE_DAY ? before.day : null)
  }
  if (before.last_charge !== after.last_charge) {
    const [original] = await tx.query<ExpenseRow>('SELECT * FROM expenses WHERE id = ?', [id])
    const stopped = { original, deletedIds: [], previousEndDate: before.last_charge }
    await resumeSeries(tx, userId, stopped)
  }
}

async function undoSeriesChange(
  undoing: Undoing,
  change: StoredChange,
  before: SeriesSnapshot,
  after: SeriesSnapshot,
): Promise<Step> {
  const { tx, userId } = undoing
  const current = (await readSeries(tx, change.id))?.series
  if (!current) return { kept: DELETED_LATER }
  const isAsLeft = current.day === after.day && current.last_charge === after.last_charge
  if (isChangedByLaterBatch(undoing, change) || !isAsLeft) return { kept: SERIES_CHANGED_LATER }
  return { undo: () => putBackSeries(tx, userId, change.id, before, after) }
}

type DeletedExpense = Pick<ExpenseSnapshot, 'date' | 'amount' | 'description'> & {
  deleted_at: string | null
  is_past_end: number | null
}

// With other values, it had come back before it was deleted again. The category and panel aren't
// compared, because they can change while it's deleted.
const hasSameValues = (row: DeletedExpense, before: ExpenseSnapshot): boolean =>
  row.date === before.date && row.amount === before.amount && row.description === before.description

// It isn't this undo that brought it back. When the batch had added it too, undoing that would
// take it away again.
const keepIfAdded = ({ addedInBatch }: Undoing, id: string): Step =>
  addedInBatch.has(id) ? { kept: CHANGED_LATER } : 'already_gone'

async function undoDeletion(
  undoing: Undoing,
  change: StoredChange,
  before: ExpenseSnapshot,
): Promise<Step> {
  for (const receipt of before.receipts) {
    if (await readReceipt(undoing.tx, receipt)) undoing.broughtBack.add(receipt)
  }
  return undoDeletionOfExpense(undoing, change, before)
}

async function undoDeletionOfExpense(
  undoing: Undoing,
  change: StoredChange,
  before: ExpenseSnapshot,
): Promise<Step> {
  const { id } = change
  const [row] = await undoing.tx.query<DeletedExpense>(
    `SELECT e.date, e.amount, e.description, e.deleted_at,
            e.date > original.recurrence_end_date AS is_past_end
     FROM expenses e LEFT JOIN expenses original ON original.id = e.source_expense_id
     WHERE e.id = ?`,
    [id],
  )
  if (!row) return undoing.addedInBatch.has(id) ? 'already_gone' : { kept: WENT_WITH_PLACE }
  if (row.deleted_at === null) {
    // The expense stays, so putting back a receipt that the batch had added to it is no use: undoing
    // that addition would remove it again.
    const isAdded = undoing.addedInBatch.has(id)
    const receipts = before.receipts.filter((r) => !isAdded || !undoing.addedInBatch.has(r))
    const { restored } = await restoreReceipts(undoing, change, receipts)
    if (restored > 0) return 'receipts_put_back'
    return keepIfAdded(undoing, id)
  }
  if (isChangedByLaterBatch(undoing, change) || !hasSameValues(row, before)) {
    return { kept: DELETED_LATER }
  }
  if (row.is_past_end) {
    // When the series goes on again after all, undoing this batch once more restores it.
    undoing.restorable.add(id)
    return { kept: SERIES_STOPPED }
  }
  return { undo: () => restore(undoing, change, before) }
}

async function undoCategory(
  { tx, userId, restorable }: Undoing,
  id: string,
  after: CategorySnapshot,
): Promise<Step> {
  const current = await readCategory(tx, id)
  if (!current) return 'already_gone'
  if (current.name !== after.name || current.color !== after.color) return { kept: CHANGED_LATER }
  const live = await tx.query(
    'SELECT 1 FROM expenses WHERE category_id = ? AND deleted_at IS NULL LIMIT 1',
    [id],
  )
  if (live.length > 0) return { kept: HAS_EXPENSES }
  const deleted = await deletedWith(tx, [id])
  if (deleted.some((expense) => restorable.has(expense.id))) {
    return { kept: HAS_RESTORABLE_EXPENSES }
  }
  return {
    undo: async () => {
      await receiptsToTray(tx, userId, deleted)
      await deleteGroup(tx, userId, 'categories', id)
    },
  }
}

// A device can put a receipt on an expense that another one deleted meanwhile. Devices with version
// 1.14.0 only show it in the tray without that key. Older versions gave a charge another ID on each
// device, so one with the same key can be live, and its receipts stay.
async function receiptsToTray(
  tx: Database,
  userId: string,
  deleted: ExpenseOccurrence[],
): Promise<void> {
  for (const expense of deleted) {
    if (await findExpenseByKey(tx, expenseOccurrenceKey(expense))) continue
    await unlinkReceiptsFromExpenses(tx, userId, [expense])
  }
}

function isReceiptAsLeft(
  undoing: Undoing,
  change: StoredChange,
  after: ReceiptSnapshot,
  current: ReceiptSnapshot,
): boolean {
  const expected = undoing.putInTray.has(change.id) ? { ...after, expense_key: null } : after
  return !isChangedByLaterBatch(undoing, change) && isSameReceipt(expected, current)
}

// The tray takes a receipt whose expense is gone. One that came from the tray gets the key that it
// had there, because a later step of this undo can bring that expense back.
async function keyToPutBack(
  { tx, putInTray }: Undoing,
  id: string,
  { expense_key, expense_id }: ReceiptSnapshot,
): Promise<string | null> {
  putInTray.delete(id)
  if (expense_key === null || expense_id === null) return expense_key
  if (await findExpenseByKey(tx, expense_key)) return expense_key
  putInTray.add(id)
  return null
}

async function undoReceiptAddition(
  undoing: Undoing,
  change: StoredChange,
  after: ReceiptSnapshot,
): Promise<Step> {
  const { tx, userId, now } = undoing
  const { id } = change
  const current = await readReceipt(tx, id)
  if (!current) return 'already_gone'
  if (undoing.broughtBack.has(id) || !isReceiptAsLeft(undoing, change, after, current)) {
    return { kept: CHANGED_LATER }
  }
  return { undo: () => changeReceipt(tx, userId, id, { deleted_at: now.toISOString() }) }
}

// Nothing when the person's own scan changed it since.
function scanToPutBack(
  before: ReceiptSnapshot,
  after: ReceiptSnapshot,
  current: ReceiptSnapshot,
): Pick<ReceiptChange, 'scan_status' | 'unclear'> {
  if (!hasSameScan(after, current)) return {}
  return { scan_status: before.scan_status, unclear: JSON.stringify(before.unclear) }
}

async function undoReceiptChange(
  undoing: Undoing,
  change: StoredChange,
  before: ReceiptSnapshot,
  after: ReceiptSnapshot,
): Promise<Step> {
  const { tx, userId, erasedReceipts } = undoing
  const { id } = change
  // A later change of this batch removed it, over 30 days ago.
  if (erasedReceipts.has(id)) return 'already_gone'
  const current = await readReceipt(tx, id)
  if (!current) return { kept: DELETED_LATER }
  if (!isReceiptAsLeft(undoing, change, after, current)) return { kept: CHANGED_LATER }
  const { vendor, date: receipt_date, total, currency } = before
  const details = {
    vendor,
    receipt_date,
    total,
    currency,
    ...scanToPutBack(before, after, current),
  }
  const expense_key = await keyToPutBack(undoing, id, before)
  return { undo: () => changeReceipt(tx, userId, id, { ...details, expense_key }) }
}

async function undoReceiptRemoval(
  undoing: Undoing,
  change: StoredChange,
  before: ReceiptSnapshot,
): Promise<Step> {
  const { tx, userId, erasedReceipts, removedInOtherBatches } = undoing
  const { id } = change
  const row = await getReceipt(tx, id)
  if (!row) return 'already_gone'
  if (row.deleted_at === null) return keepIfAdded(undoing, id)
  const { expense_key: key, vendor, receipt_date: date, total, currency } = row
  // With other values, it had come back before it was removed again.
  const isAsBefore = isSameReceipt(
    { ...before, expense_key: key, vendor, date, total, currency },
    before,
  )
  const isRemovedLater = (removedInOtherBatches.get(id) ?? 0) > change.change_id
  if (isRemovedLater || isChangedByLaterBatch(undoing, change) || !isAsBefore) {
    return { kept: DELETED_LATER }
  }
  if (isErased(undoing, row.deleted_at)) {
    erasedReceipts.add(id)
    return 'already_gone'
  }
  const expense_key = await keyToPutBack(undoing, id, before)
  return { undo: () => changeReceipt(tx, userId, id, { deleted_at: null, expense_key }) }
}

async function undoReceipt(
  undoing: Undoing,
  change: Extract<StoredChange, { table: 'receipts' }>,
): Promise<Step> {
  if (undoing.staying.has(change.id)) return { kept: EXPENSE_KEPT }
  const { before, after } = change
  if (before && after) return undoReceiptChange(undoing, change, before, after)
  if (after) return undoReceiptAddition(undoing, change, after)
  return undoReceiptRemoval(undoing, change, before!)
}

function nextStep(undoing: Undoing, change: StoredChange): Promise<Step> {
  if (change.table === 'categories') return undoCategory(undoing, change.id, change.after)
  if (change.table === 'receipts') return undoReceipt(undoing, change)
  const { before, after } = change
  if (before?.series && after?.series) {
    return undoSeriesChange(undoing, change, before.series, after.series)
  }
  if (before && after) return undoEdit(undoing, change, before, after)
  if (after) return undoAddition(undoing, change, after)
  return undoDeletion(undoing, change, before!)
}

// A deleted first charge keeps both its values and its series, for the same reason.
const withoutRepeats = (kept: KeptChange[]): KeptChange[] =>
  kept.filter(
    ({ id, reason }, index) =>
      kept.findIndex((other) => other.id === id && other.reason === reason) === index,
  )

interface TriedUndo {
  plan: UndoPlan
  keptExpenses: string[] // without those that only a receipt keeps
}

async function tryUndo(
  db: Database,
  person: Person,
  changes: StoredChange[],
  now: Date,
  context: UndoContext & Pick<Undoing, 'staying'>,
): Promise<TriedUndo> {
  const { result: tried, entries } = await planChanges(db, async (tx) => {
    const undoing: Undoing = {
      ...context,
      restorable: new Set(context.restorable),
      tx,
      userId: person.id,
      now,
      erasedReceipts: new Set(),
      putInTray: new Set(),
      broughtBack: new Set(context.receiptsOfUndoneDeletions),
    }
    const undone: number[] = []
    const already_gone: number[] = []
    const putBack: UndoneChange[] = []
    const movedBack: UndoneMove[] = []
    const kept = new Map<string, KeptChange>()
    const keptExpenses: string[] = []
    for (const change of changes) {
      const { id, change_id } = change
      const key = changeKey(id, isSeriesChange(change))
      const step = await nextStep(undoing, change)
      if (step === 'already_gone') {
        already_gone.push(change_id)
        continue
      }
      if (step === 'receipts_put_back') {
        undone.push(change_id)
        continue
      }
      // A later change of it stays, so putting back an earlier one would overwrite that.
      if (kept.has(key)) continue
      if ('kept' in step) {
        const type = RECORD_TYPES[change.table]
        kept.set(key, { type, id, name: await currentName(tx, change), reason: step.kept })
        if (change.table === 'expenses' && !step.onlyForReceipt) keptExpenses.push(id)
      } else {
        await step.undo()
        undone.push(change_id)
        if (change.table !== 'expenses' || !change.before) continue
        if (!isSeriesChange(change)) putBack.push(change)
        else if (change.after?.series) movedBack.push({ id, movedTo: change.after.series.day })
      }
    }
    const result: UndoPlan['result'] = {
      undone: undone.length + already_gone.length,
      kept: withoutRepeats([...kept.values()]),
      receipts_erased: undoing.erasedReceipts.size,
      later_charges: await countLaterCharges(tx, putBack, movedBack, context.startedAt),
    }
    return { result, undone, already_gone, keptExpenses }
  })
  const { keptExpenses, ...plan } = tried
  return { plan: { ...plan, entries }, keptExpenses }
}

/** The receipts that a batch added, on expenses it added too and that its undo keeps. */
async function receiptsOfKept(
  db: Database,
  { plan, keptExpenses }: TriedUndo,
  { addedInBatch }: UndoContext,
): Promise<Set<string>> {
  const keptAlready = new Set(plan.result.kept.map(({ id }) => id))
  const staying = new Set<string>()
  for (const id of keptExpenses.filter((expense) => addedInBatch.has(expense))) {
    for (const receipt of (await readExpense(db, id))?.receipts ?? []) {
      if (addedInBatch.has(receipt) && !keptAlready.has(receipt)) staying.add(receipt)
    }
  }
  return staying
}

/**
 * Works out how to put back what the changes did, in the order of changesToUndo. Receipts come
 * before the expense they were added to, so only a first try shows which expenses are kept.
 */
export async function planUndo(
  db: Database,
  person: Person,
  changes: StoredChange[],
  now: Date,
  context: UndoContext,
): Promise<UndoPlan> {
  const tried = await tryUndo(db, person, changes, now, { ...context, staying: new Set() })
  const staying = await receiptsOfKept(db, tried, context)
  if (staying.size === 0) return tried.plan
  return (await tryUndo(db, person, changes, now, { ...context, staying })).plan
}
