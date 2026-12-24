import type { Database } from '@pancakemaker/ledger/interface'
import {
  comparedFields,
  FIELDS,
  isSame,
  isSameCategory,
  readSeenRows,
  type Field,
  type SeenCategory,
  type SeenExpense,
  type SeenRows,
} from './test-seen-rows.js'
import { trackLastReceiptWriter, type KeptAdditions } from './test-last-receipt-writer.js'
import { trackLastSeriesWriter } from './test-last-series-writer.js'
import type { KeptChange } from './undo.js'

type Writer = 'person' | 'ai'
type Values = Record<Field, { value: unknown; by: Writer }[]> // the last one is the current one

export interface UndoFaults {
  lost: string[] // what the undo may not change or remove
  leftBehind: string[] // what the undo neither put back nor reported as kept
  wronglyKept: string[] // reported as kept, for a reason that isn't true
}

export interface LastWriter {
  personWrote: () => Promise<void>
  aiWrote: (batch: string) => Promise<void>
  aiUndid: (batch: string, kept: KeptChange[]) => Promise<UndoFaults>
}

interface BatchedExpense {
  changes: { before: SeenExpense | undefined; after: SeenExpense }[] // the ones not undone yet
  fields: Set<Field> // what the batch changed
  hasDeletion: boolean
  isTouchedByOthers: boolean
}

interface Batch {
  expenses: Map<string, BatchedExpense>
  addedCategories: Map<string, SeenCategory>
}

// The undo of an edit leaves the review and the receipts alone, so it doesn't look at them.
const FIELDS_COMPARED_BY_UNDO = FIELDS.filter((field) => field !== 'review' && field !== 'receipts')

const isAddition = ({ changes }: BatchedExpense): boolean => changes[0].before?.deleted !== 0

/**
 * Keeps track of who wrote what last. It only looks at the rows of a device that gets every
 * change, and knows nothing of what the undo itself compares.
 */
export async function trackLastWriter(db: Database): Promise<LastWriter> {
  let seen: SeenRows = { expenses: new Map(), categories: new Map(), panels: new Set() }
  const written = new Map<string, Values>()
  const batches = new Map<string, Batch>()
  const receipts = await trackLastReceiptWriter(db)
  const series = await trackLastSeriesWriter(db)

  function batchOf(id: string): Batch {
    const batch = batches.get(id) ?? { expenses: new Map(), addedCategories: new Map() }
    batches.set(id, batch)
    return batch
  }

  // Only the undo of an addition looks at the receipts.
  function touch(id: string, fields: readonly Field[], byBatch?: string): void {
    const onlyReceipts = fields.every((field) => field === 'receipts')
    for (const [batchId, { expenses }] of batches) {
      const change = expenses.get(id)
      if (!change || batchId === byBatch || (onlyReceipts && !isAddition(change))) continue
      change.isTouchedByOthers = true
    }
  }

  function addToBatch(batch: Batch, id: string, expense: SeenExpense, fields: Field[]): void {
    const change = batch.expenses.get(id) ?? {
      changes: [],
      fields: new Set<Field>(),
      hasDeletion: false,
      isTouchedByOthers: false,
    }
    change.changes.push({ before: seen.expenses.get(id), after: expense })
    for (const field of fields) change.fields.add(field)
    if (expense.deleted) change.hasDeletion = true
    batch.expenses.set(id, change)
  }

  async function wrote(by: Writer, batch?: string): Promise<void> {
    const now = await readSeenRows(db)
    for (const [id, expense] of now.expenses) {
      const was = seen.expenses.get(id)
      // Under the same external ID it can come back with a review or receipt that a device added
      // while it was deleted. Those stay the person's.
      const isAddedAgain = by === 'ai' && was?.deleted === 1 && expense.deleted === 0
      const staysPersons = (field: Field): boolean =>
        (field === 'review' || field === 'receipts') && expense[field] !== null
      const changed = FIELDS.filter(
        (field) => !was || was[field] !== expense[field] || (isAddedAgain && !staysPersons(field)),
      )
      if (changed.length === 0) continue
      const values = was
        ? written.get(id)!
        : (Object.fromEntries(FIELDS.map((field) => [field, []])) as unknown as Values)
      written.set(id, values)
      for (const field of changed) values[field].push({ value: expense[field], by })
      touch(id, changed, batch)
      const isOnlyReceipts = changed.every((field) => field === 'receipts')
      if (batch && !isOnlyReceipts) addToBatch(batchOf(batch), id, expense, changed)
    }
    for (const id of seen.expenses.keys()) if (!now.expenses.has(id)) touch(id, FIELDS)
    if (batch) {
      for (const [id, category] of now.categories) {
        if (!seen.categories.has(id)) batchOf(batch).addedCategories.set(id, category)
      }
    }
    seen = now
  }

  // A value that comes back belongs to whoever wrote it.
  function goBack(values: Values, expense: SeenExpense): void {
    for (const field of FIELDS) {
      const last = values[field].map(({ value }) => value).lastIndexOf(expense[field])
      if (last === -1) values[field].push({ value: expense[field], by: 'ai' })
      else values[field].length = last + 1
    }
  }

  // When the person set an expense back to exactly what the AI had, an undo can't tell. That it
  // came back after the batch deleted it, it can.
  function isSetBack(was: SeenExpense, field: Field, change?: BatchedExpense): boolean {
    const left = change?.changes
      .map(({ after }) => after)
      .filter(({ deleted }) => field === 'deleted' || deleted === was.deleted)
      .at(-1)
    if (!change?.isTouchedByOthers || !change.fields.has(field)) return false
    if (!left || left[field] !== was[field]) return false
    const fields = was.deleted ? comparedFields(was) : FIELDS_COMPARED_BY_UNDO
    return isSame(left, was, fields)
  }

  function isLost(field: Field, was: SeenExpense, now: SeenExpense | undefined): boolean {
    // It goes and comes back with the day and the end of its series.
    if (field === 'deleted' && (was.is_out_of_series || now?.is_out_of_series)) return false
    if (!now || now.deleted > was.deleted) return true
    return now[field] !== was[field]
  }

  function lostValues(id: string, now?: SeenExpense, change?: BatchedExpense): string[] {
    const was = seen.expenses.get(id)!
    const values = written.get(id)!
    const isPersons = (field: Field): boolean => values[field].at(-1)!.by === 'person'
    if (!now && was.deleted && isPersons('deleted')) return []
    return comparedFields(was)
      .filter((field) => isPersons(field) && isLost(field, was, now))
      .filter((field) => !isSetBack(was, field, change))
      .map((field) => `${id} ${field}: ${was[field]} -> ${now ? now[field] : 'gone'}`)
  }

  // Undoing its own batch again restores one that was kept because its series was stopped.
  const canStillBeRestored = (id: string, undoing: string, { is_past_end }: SeenExpense): boolean =>
    [...batches].some(
      ([batchId, { expenses }]) =>
        expenses.get(id)?.hasDeletion && (batchId !== undoing || is_past_end === 1),
    )

  function lostForGood(batch: string, now: SeenRows): string[] {
    return [...seen.expenses]
      .filter(([id, was]) => was.deleted && !now.expenses.has(id))
      .filter(([id, was]) => canStillBeRestored(id, batch, was))
      .map(([id]) => `${id} can't be restored any more`)
  }

  function lostCategories(now: SeenRows, { addedCategories }: Batch): string[] {
    return [...seen.categories]
      .filter(([id, was]) => {
        const category = now.categories.get(id)
        if (category) return !isSameCategory(was, category)
        const added = addedCategories.get(id)
        return !added || !isSameCategory(was, added)
      })
      .map(([id, was]) => `${id} ${JSON.stringify(was)}`)
  }

  function findLeftBehind(now: SeenRows, batch: Batch, keptIds: Set<string>): string[] {
    const expenses = [...batch.expenses]
      .filter(([id, { isTouchedByOthers }]) => !isTouchedByOthers && !keptIds.has(id))
      .map(([id, { changes }]) => ({ id, before: changes[0].before }))
      .filter(({ id, before }) => {
        const expense = now.expenses.get(id)
        if (!before || before.deleted) return expense?.deleted === 0
        return !expense || !isSame(before, expense)
      })
      .map(({ id, before }) => `${id} should be ${JSON.stringify(before ?? 'deleted')}`)
    const categories = [...batch.addedCategories.keys()].filter(
      (id) => now.categories.has(id) && !keptIds.has(id),
    )
    return [...expenses, ...categories]
  }

  function isTrue({ id, reason }: KeptChange, batchId: string, now: SeenRows): boolean {
    const { expenses, addedCategories } = batchOf(batchId)
    const change = expenses.get(id)
    const current = now.expenses.get(id)
    const isLive = current?.deleted === 0
    const inCategory = [...now.expenses].filter(([, expense]) => {
      const first = now.expenses.get(expense.source_expense_id ?? '')
      return expense.category_id === id || (expense.deleted && first?.category_id === id)
    })
    switch (reason) {
      case 'It was changed later': {
        const [added, category] = [addedCategories.get(id), now.categories.get(id)]
        if (added) return category !== undefined && !isSameCategory(added, category)
        // A receipt of the same batch can be kept, and then the added expense it is on is too.
        const addition = change!.changes.filter(({ before }) => before?.deleted !== 0).at(-1)
        const hasOtherReceipts = isLive && current.receipts !== addition?.after.receipts
        return isLive && (change!.isTouchedByOthers || (addition !== undefined && hasOtherReceipts))
      }
      case 'It has a review':
        return isLive && isAddition(change!) && current.review !== null
      case 'It has a receipt that was there before': {
        const before = change!.changes[0].after.receipts?.split(',') ?? []
        const receipts = current?.receipts?.split(',') ?? []
        return isLive && isAddition(change!) && before.some((receipt) => receipts.includes(receipt))
      }
      case 'It was deleted later':
        return !isLive && change!.isTouchedByOthers
      case 'Its old category or panel was deleted':
        return (
          isLive &&
          change!.changes.some(
            ({ before: place }) =>
              place && !(now.categories.has(place.category_id) && now.panels.has(place.panel_id)),
          )
        )
      case 'It can’t be restored, because its category or panel was deleted':
        return !seen.expenses.has(id)
      case 'It can’t be restored, because its series was stopped':
        return !isLive && seen.expenses.get(id)?.is_past_end === 1
      case 'It has expenses':
        return inCategory.some(([, expense]) => !expense.deleted)
      case 'It has deleted expenses that can still be restored':
        return inCategory.some(
          ([expenseId, expense]) =>
            expense.deleted && canStillBeRestored(expenseId, batchId, expense),
        )
      default:
        return false
    }
  }

  function keptAdditions(now: SeenRows, batch: Batch, keptIds: Set<string>): KeptAdditions {
    const [surely, maybe] = [new Set<string>(), new Set<string>()]
    for (const [id, change] of batch.expenses) {
      const expense = now.expenses.get(id)
      const added = change.changes.filter(({ before }) => before?.deleted !== 0).at(-1)?.after
      if (!added || !keptIds.has(id) || expense?.deleted !== 0) continue
      const isChanged = FIELDS.some((f) => f !== 'receipts' && added[f] !== expense[f])
      if (isChanged) surely.add(id)
      if (isChanged || change.isTouchedByOthers) maybe.add(id)
    }
    return { surely, maybe }
  }

  async function aiUndid(batchId: string, allKept: KeptChange[]): Promise<UndoFaults> {
    const now = await readSeenRows(db)
    const batch = batchOf(batchId)
    const isOnlyOfSeries = ({ id, reason }: KeptChange): boolean =>
      reason === 'Its series was changed later' ||
      (series.hasChanged(batchId, id) && !batch.expenses.has(id))
    const kept = allKept.filter((change) => change.type !== 'receipt' && !isOnlyOfSeries(change))
    const keptIds = new Set(kept.map(({ id }) => id))
    const additions = keptAdditions(now, batch, keptIds)
    const ofReceipts = await receipts.aiUndid(batchId, allKept, additions)
    const ofSeries = await series.aiUndid(batchId, allKept)
    const faults: UndoFaults = {
      lost: [
        ...[...seen.expenses.keys()].flatMap((id) =>
          lostValues(id, now.expenses.get(id), batch.expenses.get(id)),
        ),
        ...lostForGood(batchId, now),
        ...lostCategories(now, batch),
        ...ofReceipts.lost,
        ...ofSeries.lost,
      ],
      leftBehind: [
        ...findLeftBehind(now, batch, keptIds),
        ...ofReceipts.leftBehind,
        ...ofSeries.leftBehind,
      ],
      wronglyKept: [
        ...kept
          .filter((change) => !isTrue(change, batchId, now))
          .map(({ id, reason }) => `${id}: ${reason}`),
        ...ofReceipts.wronglyKept,
        ...ofSeries.wronglyKept,
      ],
    }

    for (const id of batch.expenses.keys()) if (!keptIds.has(id)) batch.expenses.delete(id)
    for (const id of batch.addedCategories.keys()) {
      if (!keptIds.has(id)) batch.addedCategories.delete(id)
    }
    for (const [id, was] of seen.expenses) {
      const expense = now.expenses.get(id)
      const changed = FIELDS.filter((field) => expense?.[field] !== was[field])
      if (changed.length === 0) continue
      touch(id, changed, batchId)
      if (!expense) continue
      goBack(written.get(id)!, expense)
      const changes = batch.expenses.get(id)?.changes ?? []
      const undone = changes.findIndex(({ before }) => before && isSame(before, expense))
      if (undone > 0) changes.length = undone
    }
    for (const [id, change] of batch.expenses) {
      if (now.expenses.get(id)?.deleted === 0) change.hasDeletion = false
    }
    seen = now
    return faults
  }

  await wrote('person')
  return {
    personWrote: async () => {
      await wrote('person')
      await receipts.wrote()
      await series.wrote()
    },
    aiWrote: async (batch) => {
      await wrote('ai', batch)
      await receipts.wrote(batch)
      await series.wrote(batch)
    },
    aiUndid,
  }
}
