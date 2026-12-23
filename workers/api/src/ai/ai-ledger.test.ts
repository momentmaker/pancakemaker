import { inspect } from 'node:util'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { saveNewExpense } from '@pancakemaker/ledger/save-expense'
import { createTestD1 } from '../test-d1.js'
import { AiLedger } from './ai-ledger.js'
import type { SqlStore } from './durable-database.js'
import { firstDevice, syncDevice, testPerson, type TestDevice } from './test-device.js'
import { createTestSqlStore } from './test-sql-store.js'

vi.mock('cloudflare:workers', () => ({
  DurableObject: class {
    constructor(
      readonly ctx: unknown,
      readonly env: unknown,
    ) {}
  },
}))

const PERSON = testPerson('a')

interface TestStorage extends SqlStore {
  deleteAll(): Promise<void>
}

let d1: D1Database
let device: TestDevice
let storage: TestStorage
let emptied: number
let beforeRead: () => Promise<void>
let ledger: AiLedger

function createStorage(): TestStorage {
  let store = createTestSqlStore()
  return {
    sql: { exec: (query, ...values) => store.sql.exec(query, ...values) },
    transaction: (work) => store.transaction(work),
    deleteAll: async () => {
      emptied += 1
      store = createTestSqlStore()
    },
  }
}

function watchReads(db: D1Database): D1Database {
  return {
    ...db,
    prepare: (sql: string) => ({
      bind: (...params: unknown[]) => {
        const statement = db.prepare(sql).bind(...params)
        return {
          ...statement,
          all: async () => {
            await beforeRead()
            return statement.all()
          },
        }
      },
    }),
  } as unknown as D1Database
}

beforeEach(async () => {
  d1 = createTestD1().db
  device = await firstDevice(d1, PERSON)
  emptied = 0
  beforeRead = async () => {}
  storage = createStorage()
  ledger = new AiLedger(
    { storage } as unknown as DurableObjectState,
    { DB: watchReads(d1) } as ConstructorParameters<typeof AiLedger>[1],
  )
})

async function addCoffee(): Promise<void> {
  const [place] = await device.db.query<{ panelId: string; categoryId: string }>(
    `SELECT p.id AS panelId, c.id AS categoryId
     FROM panels p JOIN categories c ON c.route_id = p.route_id
     WHERE p.recurrence_type IS NULL LIMIT 1`,
  )
  await saveNewExpense(device.db, device.userId, {
    ...place,
    amount: 450,
    currency: 'USD',
    date: '2026-10-05',
    description: 'Coffee at Corner Cafe',
  })
  await syncDevice(d1, device)
}

const expenseCount = async (): Promise<number> => (await ledger.overview(PERSON)).expense_count

describe('AiLedger', () => {
  it('runs calls one at a time', async () => {
    // #given
    let running = 0
    let most = 0
    beforeRead = async () => {
      running += 1
      most = Math.max(most, running)
      await new Promise((resolve) => setTimeout(resolve, 5))
      running -= 1
    }

    // #when
    await Promise.all([
      ledger.overview(PERSON),
      ledger.search(PERSON, {}),
      ledger.totals(PERSON, { groupBy: 'month' }),
      ledger.trayReceipts(PERSON),
    ])

    // #then
    expect(most).toBe(1)
  })

  it('goes on after a call that failed', async () => {
    // #given
    await addCoffee()
    beforeRead = async () => {
      beforeRead = async () => {}
      throw new Error('D1 is unavailable')
    }

    // #when
    const [first, second] = await Promise.allSettled([expenseCount(), expenseCount()])

    // #then
    expect(first.status).toBe('rejected')
    expect(second).toEqual({ status: 'fulfilled', value: 1 })
  })

  it('passes on the name of an unexpected error but none of its text', async () => {
    // #given
    beforeRead = async () => {
      throw new SyntaxError('Unexpected token in "Coffee at Corner Cafe"')
    }

    // #when
    const error: unknown = await ledger.overview(PERSON).catch((thrown: unknown) => thrown)

    // #then
    expect(error).toMatchObject({ name: 'SyntaxError', message: 'Something went wrong' })
    expect(inspect(error)).not.toContain('Corner Cafe')
  })

  it('passes on the message of an error that is meant for the AI', async () => {
    // #when
    const search = ledger.search(PERSON, { from: 'yesterday' })

    // #then
    await expect(search).rejects.toMatchObject({
      name: 'InvalidFilterError',
      message: 'from must be a date like 2026-01-31',
    })
  })

  it('empties and rebuilds a copy made by another version of the rules', async () => {
    // #given
    await addCoffee()
    await expenseCount()
    storage.sql.exec("UPDATE copy_state SET value = 'older' WHERE key = 'version'")
    storage.sql.exec('DELETE FROM expenses')

    // #when
    const count = await expenseCount()

    // #then
    expect([count, emptied]).toEqual([1, 1])
  })

  it('keeps the copy between calls when it is up to date', async () => {
    // #when
    await expenseCount()
    await addCoffee()

    // #then
    expect([await expenseCount(), emptied]).toEqual([1, 0])
  })
})
