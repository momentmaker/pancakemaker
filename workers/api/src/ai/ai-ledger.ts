import { DurableObject } from 'cloudflare:workers'
import type { Database } from '@pancakemaker/ledger/interface'
import type { Bindings } from '../types.js'
import {
  changesToday,
  changesToUndo,
  findOpenBatch,
  LogMovedError,
  MAX_BATCH_CHANGES,
  removedByUndo,
  saveChanges,
} from './batches.js'
import { limitsReset, MAX_CHANGES_PER_DAY } from './connections.js'
import { durableDatabase } from './durable-database.js'
import { readSummary } from './edit-input.js'
import {
  canSave,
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
import { InvalidEditError, isForTheAi } from './errors.js'
import {
  CopyOutOfDateError,
  logReader,
  readCursor,
  refreshCopy,
  type Person,
} from './ledger-copy.js'
import { planChanges } from './plan-changes.js'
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

// Cloudflare logs every error that leaves a Durable Object, and its text could hold expense data.
function withoutDetails(error: unknown): Error {
  if (isForTheAi(error)) return error
  const bare = new Error('Something went wrong')
  if (error instanceof Error) bare.name = error.name
  return bare
}

const MAX_TRIES = 3

const count = (value: number): string => value.toLocaleString('en-US')

interface BatchToSave {
  id: string
  connectionId: string
  summary: string | null
  changes: number
}

async function batchFor(
  db: D1Database,
  where: { userId: string; connectionId: string; now: Date },
  { batch, preview, summary }: EditOptions,
): Promise<BatchToSave> {
  const { connectionId } = where
  if (batch === undefined) {
    const id = crypto.randomUUID()
    return { id, connectionId, summary: preview ? null : readSummary(summary), changes: 0 }
  }
  const open = await findOpenBatch(db, { ...where, batch })
  if (!open) {
    throw new InvalidEditError(
      'This batch can’t be continued. Leave out batch and give a summary to start a new one.',
    )
  }
  return { id: batch, connectionId, summary: null, changes: open.changes }
}

// Nothing in an open batch was undone, so what an undo would find is all of it.
async function addedIn(db: D1Database, userId: string, batch: string): Promise<Set<string>> {
  const changes = await changesToUndo(db, userId, batch)
  return new Set(changes.filter((change) => change.before === null).map((change) => change.id))
}

async function checkLimits(
  db: D1Database,
  userId: string,
  sizes: { inBatch: number; added: number },
  now: Date,
): Promise<void> {
  if (sizes.inBatch + sizes.added > MAX_BATCH_CHANGES) {
    throw new InvalidEditError(
      `This batch would hold more than ${count(MAX_BATCH_CHANGES)} changes. Nothing was saved. Start a new one with a summary.`,
    )
  }
  if ((await changesToday(db, userId, now)) + sizes.added > MAX_CHANGES_PER_DAY) {
    throw new InvalidEditError(
      `Today’s limit of ${count(MAX_CHANGES_PER_DAY)} changes would be passed. Nothing was saved. It resets at ${limitsReset(now)}.`,
    )
  }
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

  createCategory(
    person: Person,
    connectionId: string,
    item: NewCategory,
    options: EditOptions,
  ): Promise<EditResult> {
    return this.edit(person, connectionId, options, (tx) => planCategory(tx, person.id, item))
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

  private edit(
    person: Person,
    connectionId: string,
    options: EditOptions,
    work: PlanWork,
    additions: NewExpense[] = [],
  ): Promise<EditResult> {
    return this.inTurn(async () => {
      for (let tries = 1; tries <= MAX_TRIES; tries += 1) {
        try {
          return await this.editOnce(person, connectionId, options, work, additions)
        } catch (error) {
          if (!(error instanceof LogMovedError)) throw error
        }
      }
      throw new InvalidEditError(
        'The person’s devices are syncing right now, so nothing was saved. Try again in a minute.',
      )
    })
  }

  private async editOnce(
    person: Person,
    connectionId: string,
    options: EditOptions,
    work: PlanWork,
    additions: NewExpense[],
  ): Promise<EditResult> {
    const d1 = this.env.DB
    const userId = person.id
    const db = await this.refreshedCopy(person)
    await requireSynced(db)

    const now = new Date()
    const batch = await batchFor(d1, { userId, connectionId, now }, options)
    const context: EditContext = {
      removedByUndo: await removedByUndo(d1, userId, await externalExpenseIds(userId, additions)),
      addedInBatch: batch.changes > 0 ? await addedIn(d1, userId, batch.id) : new Set(),
    }
    const { result: plan, entries } = await planChanges(db, (tx) => work(tx, context))
    if (!canSave(plan)) return editResult(plan, 'nothing_saved', null)

    const changes = plan.changes.map(({ change }) => change)
    await checkLimits(d1, userId, { inBatch: batch.changes, added: changes.length }, now)
    if (options.preview) return editResult(plan, 'preview', null)

    const cursor = await readCursor(db)
    await saveChanges(d1, { userId, cursor, entries, now, batch, changes })
    return editResult(plan, 'saved', batch.id)
  }
}
