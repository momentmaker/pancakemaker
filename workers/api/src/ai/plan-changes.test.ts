import { describe, it, expect, beforeEach } from 'vitest'
import { getEditableExpense, removeExpense } from '@pancakemaker/ledger/expense-actions'
import type { Database, DatabaseRow } from '@pancakemaker/ledger/interface'
import { runMigrations } from '@pancakemaker/ledger/migrations'
import { logSyncEntry, updateExpense } from '@pancakemaker/ledger/queries'
import { saveNewExpense } from '@pancakemaker/ledger/save-expense'
import { seedDefaultData } from '@pancakemaker/ledger/seed'
import { createTestDatabase } from '@pancakemaker/ledger/test-db'
import { durableDatabase } from './durable-database.js'
import { planChanges } from './plan-changes.js'
import { readExpense } from './snapshots.js'
import { createTestSqlStore } from './test-sql-store.js'

async function everyTable(db: Database): Promise<Record<string, DatabaseRow[]>> {
  const names = await db.query<{ name: string }>(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'",
  )
  const tables: Record<string, DatabaseRow[]> = {}
  for (const { name } of names) {
    tables[name] = await db.query(`SELECT * FROM ${name} ORDER BY rowid`)
  }
  return tables
}

describe.each([
  ['the Durable Object database', () => durableDatabase(createTestSqlStore())],
  ["a device's database", createTestDatabase],
])('planChanges over %s', (_name, openDatabase) => {
  let db: Database
  let userId: string
  let expenseId: string

  async function add(target: Database, description: string): Promise<{ id: string }> {
    const [place] = await target.query<{ panelId: string; categoryId: string }>(
      `SELECT p.id AS panelId, c.id AS categoryId
       FROM panels p JOIN categories c ON c.route_id = p.route_id LIMIT 1`,
    )
    return saveNewExpense(target, userId, {
      ...place,
      amount: 1250,
      currency: 'USD',
      date: '2026-10-05',
      description,
    })
  }

  beforeEach(async () => {
    db = openDatabase()
    await runMigrations(db)
    ;({ userId } = await seedDefaultData(db, 'a@example.com'))
    ;({ id: expenseId } = await add(db, 'Corner Cafe'))
  })

  it('returns what the work returned and logged, in order', async () => {
    // #when
    const { result, entries } = await planChanges(db, async (tx) => {
      const added = await add(tx, 'Book Shop +gift')
      const expense = (await getEditableExpense(tx, userId, expenseId))!
      await removeExpense(tx, userId, expense)
      return added.id
    })

    // #then
    expect(entries.map((entry) => [entry.table_name, entry.action])).toEqual([
      ['expenses', 'create'],
      ['tags', 'create'],
      ['expense_tags', 'create'],
      ['expenses', 'delete'],
    ])
    expect([entries[0].record_id, entries[3].record_id]).toEqual([result, expenseId])
    expect(Object.keys(entries[0]).sort()).toEqual([
      'action',
      'id',
      'local_timestamp',
      'payload',
      'record_id',
      'table_name',
    ])
  })

  it('lets the work read its own changes', async () => {
    // #when
    const { result } = await planChanges(db, async (tx) => {
      await updateExpense(tx, expenseId, { amount: 900 })
      return readExpense(tx, expenseId)
    })

    // #then
    expect(result?.amount).toBe(900)
  })

  it('leaves every table as it was', async () => {
    // #given
    const before = await everyTable(db)

    // #when
    await planChanges(db, async (tx) => {
      await add(tx, 'Book Shop +gift')
      const expense = (await getEditableExpense(tx, userId, expenseId))!
      await removeExpense(tx, userId, expense)
    })

    // #then
    expect(before.sync_log).not.toEqual([])
    expect(await everyTable(db)).toEqual(before)
  })

  it('returns no entries when nothing was logged', async () => {
    // #then
    expect(await planChanges(db, async () => 'nothing')).toEqual({ result: 'nothing', entries: [] })
  })

  it('passes on an error in the work and leaves nothing', async () => {
    // #given
    const before = await everyTable(db)

    // #when
    const failed = planChanges(db, async (tx) => {
      await logSyncEntry(tx, userId, 'expenses', expenseId, 'delete', { id: expenseId })
      throw new Error('spoiled')
    })

    // #then
    await expect(failed).rejects.toThrow('spoiled')
    expect(await everyTable(db)).toEqual(before)
  })

  it('passes on an error that comes after the work is done', async () => {
    // #given
    const failing: Database = {
      ...db,
      transaction: (work) =>
        db.transaction(work).catch(() => {
          throw new Error('The rollback failed')
        }),
    }

    // #then
    await expect(planChanges(failing, async () => 'nothing')).rejects.toThrow('The rollback failed')
  })
})
