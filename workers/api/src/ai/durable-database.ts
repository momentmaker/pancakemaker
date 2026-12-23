import type { Database, DatabaseRow } from '@pancakemaker/ledger/interface'

const MAX_VALUES = 100

export interface SqlStore {
  sql: { exec(query: string, ...values: unknown[]): { toArray(): unknown[] } }
  transaction<T>(work: () => Promise<T>): Promise<T>
}

export function durableDatabase(storage: SqlStore): Database {
  function run(sql: string, values: unknown[] = []): unknown[] {
    if (values.length > MAX_VALUES) {
      throw new Error(`A query can take ${MAX_VALUES} values, not ${values.length}`)
    }
    return storage.sql.exec(sql, ...values).toArray()
  }
  const query = async <T = DatabaseRow>(sql: string, values?: unknown[]): Promise<T[]> =>
    run(sql, values) as T[]
  const execute = async (sql: string, values?: unknown[]): Promise<void> => {
    run(sql, values)
  }
  const inTransaction: Database = { execute, query, transaction: (work) => work(inTransaction) }
  return {
    execute,
    query,
    transaction: (work) => storage.transaction(() => work(inTransaction)),
  }
}
