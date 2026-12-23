import { describe, it, expect, beforeEach } from 'vitest'
import type { Database } from '@pancakemaker/ledger/interface'
import { migrations, runMigrations } from '@pancakemaker/ledger/migrations'
import { durableDatabase } from './durable-database.js'
import { createTestSqlStore } from './test-sql-store.js'

const placeholders = (count: number): string => Array(count).fill('?').join(', ')

async function fruitNames(db: Database): Promise<string[]> {
  const rows = await db.query<{ name: string }>('SELECT name FROM fruit ORDER BY name')
  return rows.map((row) => row.name)
}

const addFruit = (db: Database, name: string): Promise<void> =>
  db.execute('INSERT INTO fruit (name) VALUES (?)', [name])

describe('durableDatabase', () => {
  let db: Database

  beforeEach(async () => {
    db = durableDatabase(createTestSqlStore())
    await db.execute('CREATE TABLE fruit (name TEXT PRIMARY KEY)')
  })

  it('returns rows as objects', async () => {
    // #given
    await addFruit(db, 'mango')

    // #when
    const rows = await db.query('SELECT name FROM fruit WHERE name = ?', ['mango'])

    // #then
    expect(rows).toEqual([{ name: 'mango' }])
  })

  it('keeps the writes of a transaction that succeeds', async () => {
    // #when
    await db.transaction(async (tx) => {
      await addFruit(tx, 'mango')
      await addFruit(tx, 'plum')
    })

    // #then
    expect(await fruitNames(db)).toEqual(['mango', 'plum'])
  })

  it('rolls back a transaction that fails', async () => {
    // #when
    const failed = db.transaction(async (tx) => {
      await addFruit(tx, 'mango')
      throw new Error('spoiled')
    })

    // #then
    await expect(failed).rejects.toThrow('spoiled')
    expect(await fruitNames(db)).toEqual([])
  })

  it('joins a nested transaction to the outer one', async () => {
    // #when
    const failed = db.transaction(async (tx) => {
      await tx.transaction(async (inner) => {
        await addFruit(inner, 'mango')
      })
      throw new Error('spoiled')
    })

    // #then
    await expect(failed).rejects.toThrow('spoiled')
    expect(await fruitNames(db)).toEqual([])
  })

  it('accepts a query with 100 values', async () => {
    // #given
    const values = Array.from({ length: 100 }, (_, index) => `fruit-${index}`)

    // #when
    const rows = await db.query(
      `SELECT name FROM fruit WHERE name IN (${placeholders(100)})`,
      values,
    )

    // #then
    expect(rows).toEqual([])
  })

  it('refuses a query with 101 values', async () => {
    // #given
    const values = Array.from({ length: 101 }, (_, index) => `fruit-${index}`)

    // #when
    const query = db.query(`SELECT name FROM fruit WHERE name IN (${placeholders(101)})`, values)

    // #then
    await expect(query).rejects.toThrow('A query can take 100 values, not 101')
  })

  it("runs the app's migrations once", async () => {
    // #given
    const fresh = durableDatabase(createTestSqlStore())

    // #when
    const firstRun = await runMigrations(fresh)
    const secondRun = await runMigrations(fresh)

    // #then
    expect([firstRun, secondRun]).toEqual([migrations.length, 0])
  })
})
