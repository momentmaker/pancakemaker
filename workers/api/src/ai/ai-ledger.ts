import { DurableObject } from 'cloudflare:workers'
import type { Database } from '@pancakemaker/ledger/interface'
import { storeReceiptFile } from '../lib/receipt-store.js'
import type { Bindings } from '../types.js'
import {
  addedInBatch,
  changesToUndo,
  earlierAdditions,
  findOpenBatch,
  getBatch,
  isOwnRecentBatch,
  lastChangesInOtherBatches,
  LogMovedError,
  MAX_BATCH_CHANGES,
  MAX_BATCH_ENTRIES,
  OWN_BATCH_HOURS,
  receiptsOfUndoneDeletions,
  receiptsRemovedInOtherBatches,
  restorableDeletions,
  saveChanges,
  savedToday,
  saveExpected,
  saveReceived,
  saveUndo,
  UNDO_DAYS,
  type Amounts,
  type BatchView,
  type OwnBatch,
} from './batches.js'
import { canEdit, limitsReset, MAX_CHANGES_PER_DAY, MAX_ENTRIES_PER_DAY } from './connections.js'
import { durableDatabase } from './durable-database.js'
import { readSummary } from './edit-input.js'
import {
  canSave,
  deletedLikeAdditions,
  editResult,
  externalExpenseIds,
  planAdditions,
  planCategory,
  planDeletions,
  planUpdates,
  type EditContext,
  type EditOptions,
  type EditPlan,
  type EditResult,
  type ExpenseChange,
  type ExpenseRef,
  type NewCategory,
  type NewExpense,
} from './edits.js'
import { EditingEndedError, InvalidEditError, isForTheAi, UnknownBatchError } from './errors.js'
import { findAccepted, findExpected, listWaiting } from './expected-receipts.js'
import {
  CopyOutOfDateError,
  logReader,
  readCursor,
  refreshCopy,
  type Person,
} from './ledger-copy.js'
import { planChanges } from './plan-changes.js'
import {
  expectResult,
  planExpected,
  type ExpectResult,
  type ReceiptToExpect,
} from './plan-expected.js'
import { planRecurring, type RecurringChange } from './plan-recurring.js'
import { planLink, planRemoval, type ReceiptLink, type ReceiptRemoval } from './plan-receipts.js'
import {
  getOverview,
  getReceiptDetails,
  getTotals,
  listTrayReceipts,
  requireSynced,
  searchExpenses,
  type ExpenseFilter,
  type ExpensePage,
  type Overview,
  type ReceiptDetails,
  type Totals,
  type TotalsQuery,
  type TrayPage,
  type TrayQuery,
} from './reads.js'
import {
  describeWaiting,
  planReceived,
  type ReceivedFile,
  type ReceivedReceipt,
  type ReceiveRefusal,
  type WaitingReceipts,
} from './receive-receipt.js'
import { deletedInAddedCategories, planUndo, type UndoContext, type UndoResult } from './undo.js'

// Cloudflare logs every error that leaves a Durable Object, and its text could hold expense data.
function withoutDetails(error: unknown): Error {
  if (isForTheAi(error)) return error
  const bare = new Error('Something went wrong')
  if (error instanceof Error) bare.name = error.name
  return bare
}

const MAX_TRIES = 3

const count = (value: number): string => value.toLocaleString('en-US')

// Its access may have ended while the call waited for its turn.
async function checkCanEdit(
  db: D1Database,
  where: { userId: string; connectionId: string; now: Date },
): Promise<void> {
  if (await canEdit(db, where.userId, where.connectionId, where.now)) return
  throw new EditingEndedError()
}

interface BatchToSave {
  id: string
  connectionId: string
  summary: string | null
  holds: Amounts
}

const NOTHING: Amounts = { changes: 0, entries: 0 }

async function batchFor(
  db: D1Database,
  where: { userId: string; connectionId: string; now: Date },
  { batch, preview, summary }: EditOptions,
): Promise<BatchToSave> {
  const { connectionId } = where
  if (batch === undefined) {
    const id = crypto.randomUUID()
    return { id, connectionId, summary: preview ? null : readSummary(summary), holds: NOTHING }
  }
  const open = await findOpenBatch(db, { ...where, batch })
  if (!open) {
    throw new InvalidEditError(
      'This batch can’t be continued. Leave out batch and give a summary to start a new one.',
    )
  }
  return { id: batch, connectionId, summary: null, holds: open }
}

const WHAT_COUNTS =
  'An expense counts as one, each tag put on it or taken off as one, a new tag as one more, ' +
  'and each receipt attached, changed or removed as one.'

async function checkLimits(
  db: D1Database,
  userId: string,
  {
    inBatch,
    added,
    addedToday = added,
  }: { inBatch: Amounts; added: Amounts; addedToday?: Amounts },
  now: Date,
): Promise<void> {
  if (inBatch.changes + added.changes > MAX_BATCH_CHANGES) {
    throw new InvalidEditError(
      `This batch would hold more than ${count(MAX_BATCH_CHANGES)} changes. Nothing was saved. Start a new one with a summary.`,
    )
  }
  if (inBatch.entries + added.entries > MAX_BATCH_ENTRIES) {
    const fitsInNewBatch = added.entries <= MAX_BATCH_ENTRIES
    const orNewBatch = fitsInNewBatch ? ', or start a new batch with a summary' : ''
    throw new InvalidEditError(
      `This batch would hold more than ${count(MAX_BATCH_ENTRIES)} log entries. Nothing was saved. ` +
        `${WHAT_COUNTS} Use fewer tags or items${orNewBatch}.`,
    )
  }
  const today = await savedToday(db, userId, now)
  if (today.changes + addedToday.changes > MAX_CHANGES_PER_DAY) {
    throw new InvalidEditError(
      `Today’s limit of ${count(MAX_CHANGES_PER_DAY)} changes would be passed. Nothing was saved. It resets at ${limitsReset(now)}.`,
    )
  }
  if (today.entries + addedToday.entries > MAX_ENTRIES_PER_DAY) {
    throw new InvalidEditError(
      `Today’s limit of ${count(MAX_ENTRIES_PER_DAY)} log entries would be passed. Nothing was saved. ` +
        `${WHAT_COUNTS} Use fewer tags or items, or go on after it resets at ${limitsReset(now)}.`,
    )
  }
}

async function checkCanUndo(
  db: D1Database,
  userId: string,
  batch: string,
  now: Date,
): Promise<BatchView> {
  const found = await getBatch(db, userId, batch, now)
  if (!found) throw new UnknownBatchError()
  if (found.not_undone === 0 && found.waiting_receipts === 0) {
    throw new InvalidEditError('Nothing in this batch is left to undo')
  }
  if (!found.can_undo) {
    throw new InvalidEditError(`This batch is older than ${UNDO_DAYS} days, so it can’t be undone`)
  }
  return found
}

async function checkIsOwn(db: D1Database, where: OwnBatch): Promise<void> {
  if (await isOwnRecentBatch(db, where)) return
  throw new InvalidEditError(
    `This connection didn’t start this batch in the last ${OWN_BATCH_HOURS} hours, so it can’t undo it. ` +
      'The person can, in Pancakemaker under Settings, AI activity.',
  )
}

type PlanWork = (tx: Database, context: EditContext) => Promise<EditPlan>

export class AiLedger extends DurableObject<Bindings> {
  private queue: Promise<unknown> = Promise.resolve()

  overview(person: Person): Promise<Overview> {
    return this.withCopy(person, getOverview)
  }

  search(person: Person, filter: ExpenseFilter): Promise<ExpensePage> {
    return this.withCopy(person, (db) => searchExpenses(db, filter))
  }

  totals(person: Person, query: TotalsQuery): Promise<Totals> {
    return this.withCopy(person, (db) => getTotals(db, query))
  }

  trayReceipts(person: Person, query: TrayQuery = {}): Promise<TrayPage> {
    return this.withCopy(person, (db) => listTrayReceipts(db, query))
  }

  receipt(person: Person, id: string): Promise<ReceiptDetails | null> {
    return this.withCopy(person, (db) => getReceiptDetails(db, id))
  }

  addExpenses(
    person: Person,
    connectionId: string,
    items: NewExpense[],
    options: EditOptions,
  ): Promise<EditResult> {
    return this.edit(
      person,
      connectionId,
      options,
      (tx, context) => planAdditions(tx, person.id, items, context),
      items,
    )
  }

  updateExpenses(
    person: Person,
    connectionId: string,
    items: ExpenseChange[],
    options: EditOptions,
  ): Promise<EditResult> {
    return this.edit(person, connectionId, options, (tx) => planUpdates(tx, person.id, items))
  }

  deleteExpenses(
    person: Person,
    connectionId: string,
    items: ExpenseRef[],
    options: EditOptions,
  ): Promise<EditResult> {
    return this.edit(person, connectionId, options, (tx) => planDeletions(tx, person.id, items))
  }

  updateRecurring(
    person: Person,
    connectionId: string,
    items: RecurringChange[],
    options: EditOptions,
  ): Promise<EditResult> {
    return this.edit(person, connectionId, options, (tx) => planRecurring(tx, person.id, items))
  }

  createCategory(
    person: Person,
    connectionId: string,
    item: NewCategory,
    options: EditOptions,
  ): Promise<EditResult> {
    return this.edit(person, connectionId, options, (tx) => planCategory(tx, person.id, item))
  }

  linkReceipt(
    person: Person,
    connectionId: string,
    item: ReceiptLink,
    options: EditOptions,
  ): Promise<EditResult> {
    return this.edit(person, connectionId, options, (tx) => planLink(tx, person.id, item))
  }

  removeReceipt(
    person: Person,
    connectionId: string,
    item: ReceiptRemoval,
    options: EditOptions,
  ): Promise<EditResult> {
    return this.edit(person, connectionId, options, (tx) => planRemoval(tx, person.id, item))
  }

  expectReceipts(
    person: Person,
    connectionId: string,
    items: ReceiptToExpect[],
    options: EditOptions,
  ): Promise<ExpectResult> {
    return this.saveInTurn(person, (db) =>
      this.expectOnce(db, person, connectionId, items, options),
    )
  }

  /** Without a connection, the person sends the file. */
  receiveReceipt(
    person: Person,
    connectionId: string | null,
    expectedId: string,
    file: ReceivedFile,
  ): Promise<ReceivedReceipt | ReceiveRefusal> {
    return this.saveInTurn(person, (db) =>
      this.receiveOnce(db, person, connectionId, expectedId, file),
    )
  }

  /** The receipt files that a batch waits for. Null for an unknown batch. */
  waitingReceipts(person: Person, batch: string): Promise<WaitingReceipts | null> {
    return this.inTurn(async () => {
      const now = new Date()
      const found = await getBatch(this.env.DB, person.id, batch, now)
      if (!found) return null
      const db = await this.refreshedCopy(person)
      const rows = await listWaiting(this.env.DB, { userId: person.id, batch, now })
      return { batch: found, waiting: await describeWaiting(db, rows) }
    })
  }

  /** For the person: any of their batches that isn't too old. */
  undo(person: Person, batch: string): Promise<UndoResult> {
    return this.saveInTurn(person, (db) => this.undoOnce(db, person, batch, null))
  }

  /** For an AI: only a batch that its connection started recently. */
  undoOwn(person: Person, connectionId: string, batch: string): Promise<UndoResult> {
    return this.saveInTurn(person, (db) => this.undoOnce(db, person, batch, connectionId))
  }

  // One call at a time, because reading the log lets another call in halfway through.
  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    const job = this.queue.then(work).catch((error: unknown) => {
      throw withoutDetails(error)
    })
    this.queue = job.catch(() => undefined)
    return job
  }

  private withCopy<T>(person: Person, work: (db: Database) => Promise<T>): Promise<T> {
    return this.inTurn(async () => work(await this.refreshedCopy(person)))
  }

  private async refreshedCopy(person: Person): Promise<Database> {
    const db = durableDatabase(this.ctx.storage)
    const readPage = logReader(this.env.DB, person.id)
    try {
      await refreshCopy(db, person, readPage)
    } catch (error) {
      if (!(error instanceof CopyOutOfDateError)) throw error
      await this.ctx.storage.deleteAll()
      await refreshCopy(db, person, readPage)
    }
    return db
  }

  private saveInTurn<T>(person: Person, work: (db: Database) => Promise<T>): Promise<T> {
    return this.inTurn(async () => {
      for (let tries = 1; tries <= MAX_TRIES; tries += 1) {
        try {
          const db = await this.refreshedCopy(person)
          return await work(db)
        } catch (error) {
          if (!(error instanceof LogMovedError)) throw error
        }
      }
      throw new InvalidEditError(
        'Devices are syncing right now, so nothing was saved. Try again in a minute.',
      )
    })
  }

  private edit(
    person: Person,
    connectionId: string,
    options: EditOptions,
    work: PlanWork,
    additions: NewExpense[] = [],
  ): Promise<EditResult> {
    return this.saveInTurn(person, (db) =>
      this.editOnce(db, person, connectionId, options, work, additions),
    )
  }

  private async startEdit(
    db: Database,
    { id: userId }: Person,
    connectionId: string,
    options: EditOptions,
  ): Promise<{ userId: string; now: Date; batch: BatchToSave }> {
    await requireSynced(db)
    const now = new Date()
    await checkCanEdit(this.env.DB, { userId, connectionId, now })
    const batch = await batchFor(this.env.DB, { userId, connectionId, now }, options)
    return { userId, now, batch }
  }

  private async editOnce(
    db: Database,
    person: Person,
    connectionId: string,
    options: EditOptions,
    work: PlanWork,
    additions: NewExpense[],
  ): Promise<EditResult> {
    const d1 = this.env.DB
    const { userId, now, batch } = await this.startEdit(db, person, connectionId, options)
    const context: EditContext = {
      earlierAdditions: await earlierAdditions(d1, userId, [
        ...(await externalExpenseIds(userId, additions)),
        ...(await deletedLikeAdditions(db, additions)),
      ]),
      addedInBatch: batch.holds.changes > 0 ? await addedInBatch(d1, userId, batch.id) : new Set(),
    }
    const { result: plan, entries } = await planChanges(db, (tx) => work(tx, context))
    if (!canSave(plan)) return editResult(plan, 'nothing_saved', null)

    const changes = plan.changes.map(({ change }) => change)
    const added = { changes: changes.length, entries: entries.length }
    await checkLimits(d1, userId, { inBatch: batch.holds, added }, now)
    if (options.preview) return editResult(plan, 'preview', null)

    const cursor = await readCursor(db)
    await saveChanges(d1, { userId, cursor, entries, now, batch, changes })
    return editResult(plan, 'saved', batch.id)
  }

  private async expectOnce(
    db: Database,
    person: Person,
    connectionId: string,
    items: ReceiptToExpect[],
    options: EditOptions,
  ): Promise<ExpectResult> {
    const d1 = this.env.DB
    const { userId, now, batch } = await this.startEdit(db, person, connectionId, options)
    const plan = await planExpected(db, userId, items, (keys) => findExpected(d1, userId, keys))
    if (plan.problems.length > 0 || plan.receipts.length === 0) {
      return expectResult(plan, 'nothing_saved', null)
    }

    const receipts = plan.receipts.map(({ row }) => row)
    const replaced = plan.receipts.flatMap(({ replaces }) => replaces?.id ?? [])
    const addedToBatch = receipts.filter((row) => row.batch_id !== batch.id).length
    const addedToday = receipts.filter((row) => row.batch_id === null).length
    const limits = {
      inBatch: batch.holds,
      added: { changes: addedToBatch, entries: addedToBatch },
      addedToday: { changes: addedToday, entries: addedToday },
    }
    await checkLimits(d1, userId, limits, now)
    if (options.preview) return expectResult(plan, 'preview', null)

    const cursor = await readCursor(db)
    await saveExpected(d1, {
      userId,
      cursor,
      now,
      batch,
      receipts,
      replaced,
      addedToBatch,
      addedToday,
    })
    return expectResult(plan, 'saved', batch.id)
  }

  // The file is stored before its receipt exists. When saving fails, the row still waits, so
  // sending the file again finishes it, and an undo or the daily job erases the file.
  private async receiveOnce(
    db: Database,
    { id: userId }: Person,
    connectionId: string | null,
    expectedId: string,
    file: ReceivedFile,
  ): Promise<ReceivedReceipt | ReceiveRefusal> {
    const d1 = this.env.DB
    const now = new Date()
    if (connectionId !== null) await checkCanEdit(d1, { userId, connectionId, now })
    const expected = await findAccepted(d1, { userId, id: expectedId, now })
    if (!expected) return { status: 'refused', code: 'not_expected' }
    if (expected.received_at !== null) return { status: 'refused', code: 'already_received' }
    const { result: planned, entries } = await planChanges(db, (tx) =>
      planReceived(tx, userId, expected, file),
    )
    if (!planned) return { status: 'refused', code: 'already_received' }

    const refusal = await storeReceiptFile(
      this.env,
      { ...file, userId, id: expectedId },
      { replace: true },
    )
    if (refusal) return { status: 'refused', file: refusal }

    const batch = { id: expected.batch_id, userId, connectionId: expected.connection_id }
    const cursor = await readCursor(db)
    const { change, received } = planned
    await saveReceived(d1, { userId, cursor, entries, now, batch, connectionId, change })
    return received
  }

  private async undoOnce(
    db: Database,
    person: Person,
    batch: string,
    connectionId: string | null, // null for the person
  ): Promise<UndoResult> {
    const d1 = this.env.DB
    const userId = person.id
    const now = new Date()
    if (connectionId !== null) await checkCanEdit(d1, { userId, connectionId, now })
    const { created_at: startedAt, waiting_receipts } = await checkCanUndo(d1, userId, batch, now)
    if (connectionId !== null) await checkIsOwn(d1, { userId, connectionId, batch, now })
    const changes = await changesToUndo(d1, userId, batch)
    const deleted = await deletedInAddedCategories(db, changes)
    const context: UndoContext = {
      startedAt,
      addedInBatch: await addedInBatch(d1, userId, batch),
      changesInOtherBatches: await lastChangesInOtherBatches(d1, userId, batch),
      receiptsOfUndoneDeletions: await receiptsOfUndoneDeletions(d1, userId, batch),
      removedInOtherBatches: await receiptsRemovedInOtherBatches(d1, userId, batch),
      restorable: await restorableDeletions(d1, userId, deleted, { exceptBatch: batch, now }),
    }

    const plan = await planUndo(db, person, changes, now, context)
    const { undone, already_gone, entries } = plan
    const result = { ...plan.result, stopped_waiting: waiting_receipts }
    if (result.undone === 0 && waiting_receipts === 0) return result

    const cursor = await readCursor(db)
    await saveUndo(d1, { userId, cursor, entries, now, batch, connectionId, undone, already_gone })
    return result
  }
}
