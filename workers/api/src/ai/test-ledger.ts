import { expect } from 'vitest'
import type { Database } from '@pancakemaker/ledger/interface'
import type { AiLedger } from './ai-ledger.js'
import type { SqlStore } from './durable-database.js'
import type { Person } from './ledger-copy.js'
import {
  anotherDevice,
  ledgerRows,
  readWholeLog,
  syncDevice,
  type TestDevice,
} from './test-device.js'
import { createTestSqlStore } from './test-sql-store.js'

export interface TestStorage extends SqlStore {
  deleteAll(): Promise<void>
}

export function createStorage(onEmptied: () => void = () => {}): TestStorage {
  let store = createTestSqlStore()
  return {
    sql: { exec: (query, ...values) => store.sql.exec(query, ...values) },
    transaction: (work) => store.transaction(work),
    deleteAll: async () => {
      onEmptied()
      store = createTestSqlStore()
    },
  }
}

export interface Interruptions {
  beforeRead?: () => Promise<void>
  beforeSave?: () => Promise<void>
}

/** A database on which something else can happen right before a read of rows or a save. */
export function watched(db: D1Database, interruptions: Interruptions): D1Database {
  return {
    ...db,
    batch: async (statements: D1PreparedStatement[]) => {
      await interruptions.beforeSave?.()
      return db.batch(statements)
    },
    prepare: (sql: string) => ({
      bind: (...params: unknown[]) => {
        const statement = db.prepare(sql).bind(...params)
        return {
          ...statement,
          all: async () => {
            await interruptions.beforeRead?.()
            return statement.all()
          },
        }
      },
    }),
  } as unknown as D1Database
}

/** The rows of a copy, read like those of a device. */
export const copyAsDatabase = ({ db }: TestDevice, storage: TestStorage): Database => ({
  ...db,
  query: async <T>(sql: string) => storage.sql.exec(sql).toArray() as T[],
})

/** Expects the same rows on every device, on a new one and in the copy. */
export async function expectSameRows(
  d1: D1Database,
  person: Person,
  [device, ...others]: TestDevice[],
  { ledger, storage }: { ledger: AiLedger; storage: TestStorage },
): Promise<void> {
  for (const each of [device, ...others]) await syncDevice(d1, each)
  await ledger.overview(person)
  const log = await readWholeLog(d1, person)
  const expected = await ledgerRows(device.db, log)
  const joined = await anotherDevice(d1, person)
  for (const { db } of [...others, joined, { db: copyAsDatabase(device, storage) }]) {
    expect(await ledgerRows(db, log)).toEqual(expected)
  }
}
