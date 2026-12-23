import { DurableObject } from 'cloudflare:workers'
import type { Database } from '@pancakemaker/ledger/interface'
import type { Bindings } from '../types.js'
import { durableDatabase } from './durable-database.js'
import { CopyOutOfDateError, logReader, refreshCopy, type Person } from './ledger-copy.js'

export class AiLedger extends DurableObject<Bindings> {
  private queue: Promise<unknown> = Promise.resolve()

  // One call at a time, because reading the log lets another call in halfway through.
  private withCopy<T>(person: Person, work: (db: Database) => Promise<T>): Promise<T> {
    const job = this.queue.then(() => this.refreshThen(person, work))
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
