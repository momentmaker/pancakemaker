import BetterSqlite3 from 'better-sqlite3'
import type { Database, DatabaseRow } from './interface.js'

export function createTestDatabase(): Database {
  const sqlite = new BetterSqlite3(':memory:')
  sqlite.pragma('journal_mode = WAL')
  sqlite.pragma('foreign_keys = ON')

  let transactions: Promise<void> = Promise.resolve()

  const database: Database = {
    async execute(sql: string, params: unknown[] = []): Promise<void> {
      if (params.length === 0) {
        sqlite.exec(sql)
        return
      }
      sqlite.prepare(sql).run(...params)
    },

    async query<T = DatabaseRow>(sql: string, params: unknown[] = []): Promise<T[]> {
      return sqlite.prepare(sql).all(...params) as T[]
    },

    // Queued like the browser database, so two at once don't collide.
    transaction(fn): Promise<void> {
      const result = transactions.then(async () => {
        sqlite.exec('BEGIN TRANSACTION')
        try {
          await fn(transactionDb)
          sqlite.exec('COMMIT')
        } catch (err) {
          sqlite.exec('ROLLBACK')
          throw err
        }
      })
      transactions = result.catch(() => {})
      return result
    },
  }
  const transactionDb: Database = {
    execute: (sql, params) => database.execute(sql, params),
    query: <T = DatabaseRow>(sql: string, params?: unknown[]) => database.query<T>(sql, params),
    transaction: (fn) => fn(transactionDb),
  }
  return database
}
