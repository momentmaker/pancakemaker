import BetterSqlite3 from 'better-sqlite3'
import type { SqlStore } from './durable-database.js'

export function createTestSqlStore(): SqlStore {
  const sqlite = new BetterSqlite3(':memory:')
  sqlite.pragma('foreign_keys = ON')

  function run(query: string, values: unknown[]): unknown[] {
    let statement: BetterSqlite3.Statement
    try {
      statement = sqlite.prepare(query)
    } catch (error) {
      // better-sqlite3 refuses to prepare more than one statement at a time.
      if (values.length > 0 || !(error instanceof RangeError)) throw error
      sqlite.exec(query)
      return []
    }
    if (statement.reader) return statement.all(...values)
    statement.run(...values)
    return []
  }

  return {
    sql: {
      exec: (query, ...values) => {
        const rows = run(query, values)
        return { toArray: () => rows }
      },
    },
    transaction: async (work) => {
      sqlite.exec('BEGIN')
      try {
        const result = await work()
        sqlite.exec('COMMIT')
        return result
      } catch (error) {
        sqlite.exec('ROLLBACK')
        throw error
      }
    },
  }
}
