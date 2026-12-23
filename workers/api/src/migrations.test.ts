import BetterSqlite3 from 'better-sqlite3'
import { beforeEach, describe, expect, it } from 'vitest'
import { readMigrations } from './test-d1.js'

const EXPECTED_RECEIPTS = '0008_ai_expected_receipts.sql'

let sqlite: BetterSqlite3.Database

function migrate(isWanted: (file: string) => boolean): void {
  for (const { file, sql } of readMigrations()) if (isWanted(file)) sqlite.exec(sql)
}

function addChange(tableName: string): void {
  sqlite
    .prepare(`INSERT INTO ai_batch_changes (batch_id, table_name, record_id) VALUES ('b', ?, 'r')`)
    .run(tableName)
}

const allChanges = (): unknown[] =>
  sqlite.prepare('SELECT * FROM ai_batch_changes ORDER BY id').all()

const indexes = (): unknown[] =>
  sqlite
    .prepare(
      `SELECT name, sql FROM sqlite_master
       WHERE type = 'index' AND tbl_name = 'ai_batch_changes' ORDER BY name`,
    )
    .all()

describe('0008, on a database an AI has already changed', () => {
  beforeEach(() => {
    sqlite = new BetterSqlite3(':memory:')
    migrate((file) => file < EXPECTED_RECEIPTS)
    sqlite.exec(`
      INSERT INTO ai_batch_changes (id, batch_id, table_name, record_id, before, after, undone)
      VALUES (9, 'batch-2', 'categories', 'category-1', '{"name":"Food"}', NULL, 2),
             (3, 'batch-1', 'expenses', 'expense-1', NULL, '{"amount":450}', 0),
             (4, 'batch-1', 'expenses', 'expense-2', '{"amount":1}', '{"amount":2}', 1)
    `)
  })

  it('keeps every change with its ID', () => {
    // #given
    const before = allChanges()

    // #when
    migrate((file) => file === EXPECTED_RECEIPTS)

    // #then
    expect(before).toHaveLength(3)
    expect(allChanges()).toEqual(before)
  })

  it('keeps the indexes', () => {
    // #given
    const before = indexes()

    // #when
    migrate((file) => file === EXPECTED_RECEIPTS)

    // #then
    expect(before).toHaveLength(2)
    expect(indexes()).toEqual(before)
  })

  it('accepts a change of a receipt, after the earlier ones', () => {
    // #given
    migrate((file) => file === EXPECTED_RECEIPTS)

    // #when
    addChange('receipts')

    // #then
    expect(allChanges().at(-1)).toMatchObject({ id: 10, table_name: 'receipts', undone: 0 })
  })

  it('still refuses a change of another table', () => {
    // #given
    migrate((file) => file === EXPECTED_RECEIPTS)

    // #then
    expect(() => addChange('panels')).toThrow('CHECK constraint failed')
  })
})
