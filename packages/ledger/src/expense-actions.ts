import { isAnswerTag } from './answer-tags.js'
import type { Database } from './interface.js'
import {
  createExpense,
  logSyncEntry,
  restoreExpense,
  softDeleteExpense,
  updateExpense,
  EXPENSE_REVIEW_FIELDS,
  EXPENSE_REVIEW_JOIN,
  type ExpenseRow,
  type ReviewedExpense,
} from './queries.js'
import { getTagsForExpenses, tagExpense, untagExpense } from './lenses.js'
import { removeReceiptsWithExpenses, restoreReceiptsWithExpenses } from './receipts.js'
import { splitTags } from './capture.js'
import { localDateString } from './month.js'
import { logExpenseChange, logRecurrenceDay, logSeriesEnd } from './expense-log.js'
import { deletedMessage, repeatDayMessage, stoppedMessage } from './undo-messages.js'
import {
  recurrenceDayOf,
  stopRecurringFrom,
  undoStopRecurring,
  type StopRecurringResult,
} from './recurring-generator.js'
import { MAX_RECURRENCE_DAY } from './series-rules.js'
import type { UndoEntry } from './undo-entry.js'

export interface EditableExpense extends ReviewedExpense {
  route_id: string
  panel_name: string
  panel_recurrence_type: string | null
  category_name: string
}

export interface ExpenseEdit {
  amount: number
  description: string
  date: string
  panelId: string
  categoryId: string
  recurrenceDay?: number // moves the charges to come of a monthly series
}

export async function getEditableExpense(
  db: Database,
  userId: string,
  id: string,
): Promise<EditableExpense | null> {
  const [row] = await db.query<EditableExpense>(
    `SELECT e.*, r.id AS route_id, p.name AS panel_name, p.recurrence_type AS panel_recurrence_type,
            c.name AS category_name, ${EXPENSE_REVIEW_FIELDS}
     FROM expenses e
     JOIN panels p ON e.panel_id = p.id
     JOIN routes r ON p.route_id = r.id
     JOIN categories c ON e.category_id = c.id
     ${EXPENSE_REVIEW_JOIN}
     WHERE e.id = ? AND r.user_id = ?`,
    [id, userId],
  )
  return row ?? null
}

// Charges are added only while the first one of a series is there.
export function startsSeries(
  expense: Pick<ExpenseRow, 'source_expense_id' | 'recurrence_end_date'>,
  panelRecurrence: string | null | undefined,
): boolean {
  return Boolean(panelRecurrence) && !expense.source_expense_id && !expense.recurrence_end_date
}

export function belongsToSeries(expense: EditableExpense): boolean {
  return Boolean(
    expense.source_expense_id ||
    expense.is_recurring ||
    expense.recurrence_type ||
    expense.panel_recurrence_type,
  )
}

export class ExpenseEditError extends Error {
  override name = 'ExpenseEditError'
}

async function unchangedExpense(db: Database, userId: string, expected: ExpenseRow) {
  const live = await getEditableExpense(db, userId, expected.id)
  if (
    !live ||
    live.updated_at !== expected.updated_at ||
    live.deleted_at !== expected.deleted_at ||
    live.amount !== expected.amount ||
    live.description !== expected.description ||
    live.date !== expected.date ||
    live.panel_id !== expected.panel_id ||
    live.category_id !== expected.category_id ||
    live.currency !== expected.currency ||
    live.source_expense_id !== expected.source_expense_id ||
    live.recurrence_end_date !== expected.recurrence_end_date
  ) {
    throw new ExpenseEditError('This expense changed. Open it again to see the latest version.')
  }
  return live
}

async function verifyDestination(
  db: Database,
  userId: string,
  row: EditableExpense,
  panelId: string,
  categoryId: string,
  moving: boolean,
) {
  const [target] = await db.query<{
    currency: string
    is_archived: number
    recurrence_type: string | null
  }>(
    `SELECT p.currency, p.is_archived, p.recurrence_type
     FROM panels p JOIN routes r ON r.id = p.route_id JOIN categories c ON c.route_id = r.id
     WHERE r.user_id = ? AND p.id = ? AND c.id = ?`,
    [userId, panelId, categoryId],
  )
  if (!target) throw new ExpenseEditError('Choose a category in the destination panel’s route.')
  if (
    moving &&
    (target.currency !== row.currency || target.is_archived || target.recurrence_type)
  ) {
    throw new ExpenseEditError(`Choose an active, one-off panel in ${row.currency}.`)
  }
}

function validDate(date: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return false
  const value = new Date(date + 'T00:00:00Z')
  return !Number.isNaN(value.getTime()) && value.toISOString().startsWith(date)
}

export async function editExpense(
  db: Database,
  userId: string,
  original: EditableExpense,
  input: ExpenseEdit,
  options: { parseTags: boolean } = { parseTags: true },
): Promise<UndoEntry> {
  if (
    !Number.isSafeInteger(input.amount) ||
    !validDate(input.date) ||
    input.description.length > 500
  ) {
    throw new ExpenseEditError('Check the amount, date, and note before saving.')
  }
  let saved!: ExpenseRow
  let addedTags: string[] = []
  let movedSeries: MovedSeries | undefined
  const moving = input.panelId !== original.panel_id
  await db.transaction(async (tx) => {
    const live = await unchangedExpense(tx, userId, original)
    if (live.deleted_at) throw new ExpenseEditError('This expense was removed.')
    if (belongsToSeries(live) && (moving || input.date !== live.date)) {
      throw new ExpenseEditError('Edit the amount, note, or category for a recurring expense.')
    }
    await verifyDestination(tx, userId, live, input.panelId, input.categoryId, moving)
    const noteChanged = input.description !== (live.description ?? '')
    let note: { text: string | null; tags: string[] } = { text: live.description, tags: [] }
    if (noteChanged) {
      note = options.parseTags
        ? splitTags(input.description.trim())
        : { text: input.description, tags: [] }
    }
    saved = (await updateExpense(tx, live.id, {
      panelId: input.panelId,
      categoryId: input.categoryId,
      amount: input.amount,
      date: input.date,
      description: note.text || null,
    }))!
    if (note.tags.length > 0) {
      const existing = (await getTagsForExpenses(tx, [live.id])).get(live.id) ?? []
      addedTags = note.tags.filter((tag) => !existing.includes(tag))
      await tagExpense(tx, userId, live.id, addedTags)
    }
    await logExpenseChange(tx, userId, saved)
    if (input.recurrenceDay !== undefined) {
      movedSeries = await moveSeries(tx, userId, live, input.recurrenceDay)
      if (movedSeries.saved.id === saved.id) saved = movedSeries.saved
    }
  })
  return {
    message: moving ? 'Expense moved.' : 'Expense updated.',
    undo: () =>
      db.transaction(async (tx) => {
        await unchangedExpense(tx, userId, saved)
        if (movedSeries) await moveSeriesBack(tx, userId, movedSeries)
        const restored = (await updateExpense(tx, original.id, {
          panelId: original.panel_id,
          categoryId: original.category_id,
          amount: original.amount,
          date: original.date,
          description: original.description,
        }))!
        for (const tag of addedTags) await untagExpense(tx, userId, original.id, tag)
        await logExpenseChange(tx, userId, restored)
      }),
  }
}

export async function duplicateExpense(
  db: Database,
  userId: string,
  original: EditableExpense,
  destinationPanelId: string,
): Promise<UndoEntry> {
  let copy!: ExpenseRow
  await db.transaction(async (tx) => {
    const live = await unchangedExpense(tx, userId, original)
    if (live.deleted_at) throw new ExpenseEditError('This expense was removed.')
    await verifyDestination(tx, userId, live, destinationPanelId, live.category_id, true)
    copy = await createExpense(tx, {
      panelId: destinationPanelId,
      categoryId: live.category_id,
      amount: live.amount,
      currency: live.currency,
      date: localDateString(),
      description: live.description ?? undefined,
    })
    await logSyncEntry(tx, userId, 'expenses', copy.id, 'create', { ...copy })
    const tags = (await getTagsForExpenses(tx, [live.id])).get(live.id) ?? []
    const copied = tags.filter((tag) => !isAnswerTag(tag))
    if (copied.length > 0) await tagExpense(tx, userId, copy.id, copied)
  })
  return {
    message: 'Expense duplicated for today.',
    undo: () =>
      db.transaction(async (tx) => {
        await unchangedExpense(tx, userId, copy)
        await softDeleteExpense(tx, copy.id)
        await removeReceiptsWithExpenses(tx, userId, [copy.id])
        await logSyncEntry(tx, userId, 'expenses', copy.id, 'delete', { id: copy.id })
      }),
  }
}

export async function removeExpense(
  db: Database,
  userId: string,
  original: EditableExpense,
): Promise<UndoEntry> {
  let removed!: EditableExpense
  await db.transaction(async (tx) => {
    const live = await unchangedExpense(tx, userId, original)
    if (live.deleted_at) throw new ExpenseEditError('This expense was already removed.')
    await softDeleteExpense(tx, live.id)
    await removeReceiptsWithExpenses(tx, userId, [live.id])
    removed = (await getEditableExpense(tx, userId, live.id))!
    await logSyncEntry(tx, userId, 'expenses', live.id, 'delete', { id: live.id })
  })
  return {
    message: deletedMessage(original),
    undo: () =>
      db.transaction(async (tx) => {
        await unchangedExpense(tx, userId, removed)
        const restored = (await restoreExpense(tx, original.id))!
        await restoreReceiptsWithExpenses(tx, userId, [original.id], removed.deleted_at)
        await logExpenseChange(tx, userId, restored)
      }),
  }
}

export async function removeRecurringSeries(
  db: Database,
  userId: string,
  copy: EditableExpense,
): Promise<UndoEntry> {
  let stopped!: StopRecurringResult
  await db.transaction(async (tx) => {
    const live = await unchangedExpense(tx, userId, copy)
    const source =
      live.source_expense_id && (await getEditableExpense(tx, userId, live.source_expense_id))
    if (!source || live.deleted_at || source.deleted_at)
      throw new ExpenseEditError('This recurring series is unavailable.')
    stopped = await stopRecurringFrom(tx, live)
    await logSeriesEnd(tx, userId, stopped.original)
    for (const id of stopped.deletedIds)
      await logSyncEntry(tx, userId, 'expenses', id, 'delete', { id })
    await removeReceiptsWithExpenses(tx, userId, stopped.deletedIds)
  })
  return {
    message: stoppedMessage(copy),
    undo: () =>
      db.transaction(async (tx) => {
        await unchangedExpense(tx, userId, stopped.original)
        for (const id of stopped.deletedIds) {
          const row = await getEditableExpense(tx, userId, id)
          if (
            !row ||
            row.deleted_at !== stopped.original.updated_at ||
            row.updated_at !== stopped.original.updated_at
          ) {
            throw new ExpenseEditError('The recurring series changed before Undo could restore it.')
          }
        }
        await resumeSeries(tx, userId, stopped)
      }),
  }
}

/** Lets a stopped series go on, with the charges that its stop took away. */
export async function resumeSeries(
  tx: Database,
  userId: string,
  stopped: StopRecurringResult,
): Promise<void> {
  const { original, restoredIds } = await undoStopRecurring(tx, stopped)
  await restoreReceiptsWithExpenses(tx, userId, restoredIds, stopped.original.updated_at)
  await logSeriesEnd(tx, userId, original)
  for (const id of restoredIds) {
    await logSyncEntry(tx, userId, 'expenses', id, 'update', {
      id,
      deleted_at: null,
      updated_at: original.updated_at,
    })
  }
}

/** Ends a series, given its first charge, on the date of the last charge to keep. */
export async function endSeries(
  tx: Database,
  userId: string,
  id: string,
  lastDate: string,
): Promise<void> {
  const saved = await updateExpense(tx, id, { recurrenceEndDate: lastDate })
  await logSeriesEnd(tx, userId, saved!)
}

/** The first charge of a series that still runs, found from any of its charges. */
export async function getRunningSeries(
  db: Database,
  userId: string,
  charge: Pick<ExpenseRow, 'id' | 'source_expense_id'>,
): Promise<EditableExpense | null> {
  const first = await getEditableExpense(db, userId, charge.source_expense_id ?? charge.id)
  if (!first || first.deleted_at || !startsSeries(first, first.panel_recurrence_type)) return null
  return first
}

export interface MonthlySeries {
  day: number
  lastDate: string
}

/** Null for a charge that isn't in a monthly series that still runs. */
export async function getMonthlySeries(
  db: Database,
  userId: string,
  charge: EditableExpense,
): Promise<MonthlySeries | null> {
  if (charge.panel_recurrence_type !== 'monthly') return null
  const first = await getRunningSeries(db, userId, charge)
  if (!first) return null
  const [{ last }] = await db.query<{ last: string | null }>(
    'SELECT MAX(date) AS last FROM expenses WHERE source_expense_id = ?',
    [first.id],
  )
  return { day: recurrenceDayOf(first), lastDate: last ?? first.date }
}

interface MovedSeries {
  saved: ExpenseRow
  previousDay: number | null
}

/** Moves a series, given its first charge. Without a day, it repeats on the day of that charge. */
export async function saveRecurrenceDay(
  tx: Database,
  userId: string,
  id: string,
  recurrenceDay: number | null,
): Promise<ExpenseRow> {
  const saved = (await updateExpense(tx, id, { recurrenceDay }))!
  await logRecurrenceDay(tx, userId, saved)
  return saved
}

async function moveSeries(
  tx: Database,
  userId: string,
  charge: EditableExpense,
  day: number,
): Promise<MovedSeries> {
  if (!Number.isInteger(day) || day < 1 || day > MAX_RECURRENCE_DAY) {
    throw new ExpenseEditError(`Choose a day from 1 to ${MAX_RECURRENCE_DAY}.`)
  }
  if (charge.panel_recurrence_type !== 'monthly') {
    throw new ExpenseEditError('Only a monthly charge can move to another day.')
  }
  const first = await getRunningSeries(tx, userId, charge)
  if (!first) throw new ExpenseEditError('This series was stopped, so it has no next charge.')
  const saved = await saveRecurrenceDay(tx, userId, first.id, day)
  return { saved, previousDay: first.recurrence_day }
}

async function moveSeriesBack(
  tx: Database,
  userId: string,
  { saved, previousDay }: MovedSeries,
): Promise<void> {
  await unchangedExpense(tx, userId, saved)
  await saveRecurrenceDay(tx, userId, saved.id, previousDay)
}

/** Moves the charges to come of a monthly series. Those already added keep their dates. */
export async function changeRecurrenceDay(
  db: Database,
  userId: string,
  charge: EditableExpense,
  day: number,
): Promise<UndoEntry> {
  let moved!: MovedSeries
  await db.transaction(async (tx) => {
    const live = await unchangedExpense(tx, userId, charge)
    if (live.deleted_at) throw new ExpenseEditError('This expense was removed.')
    moved = await moveSeries(tx, userId, live, day)
  })
  return {
    message: repeatDayMessage(charge, day),
    undo: () => db.transaction((tx) => moveSeriesBack(tx, userId, moved)),
  }
}
