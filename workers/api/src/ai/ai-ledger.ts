import { DurableObject } from 'cloudflare:workers'
import type { Database } from '@pancakemaker/ledger/interface'
import type { Bindings } from '../types.js'
import { durableDatabase } from './durable-database.js'
import { isForTheAi } from './errors.js'
import { CopyOutOfDateError, logReader, refreshCopy, type Person } from './ledger-copy.js'
import {
  getOverview,
  getReceiptDetails,
  getTotals,
  listTrayReceipts,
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

  // One call at a time, because reading the log lets another call in halfway through.
  private withCopy<T>(person: Person, work: (db: Database) => Promise<T>): Promise<T> {
    const job = this.queue
      .then(() => this.refreshThen(person, work))
      .catch((error: unknown) => {
        throw withoutDetails(error)
      })
    this.queue = job.catch(() => undefined)
    return job
  }

  private async refreshThen<T>(person: Person, work: (db: Database) => Promise<T>): Promise<T> {
    const db = durableDatabase(this.ctx.storage)
    const readPage = logReader(this.env.DB, person.id)
    try {
      await refreshCopy(db, person, readPage)
    } catch (error) {
      if (!(error instanceof CopyOutOfDateError)) throw error
      await this.ctx.storage.deleteAll()
      await refreshCopy(db, person, readPage)
    }
    return work(db)
  }
}
