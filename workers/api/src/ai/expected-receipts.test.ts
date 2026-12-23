import { beforeEach, describe, expect, it } from 'vitest'
import { createTestD1 } from '../test-d1.js'
import { getBatch, listBatches } from './batches.js'
import { eraseOldExpected, EXPECTED_DAYS } from './expected-receipts.js'

const NOW = new Date('2026-03-31T12:00:00.000Z')
const DAY = 24 * 60 * 60 * 1000
const EXPIRES = new Date(NOW.getTime() - EXPECTED_DAYS * DAY)
const EXPIRED = new Date(EXPIRES.getTime() - 1)

let db: D1Database

beforeEach(() => {
  db = createTestD1().db
})

interface TestRow {
  id: string
  user?: string
  batch?: string
  at?: Date
  received?: boolean
}

async function addRow({ id, user = 'user-1', batch = 'batch-1', ...row }: TestRow): Promise<void> {
  const at = (row.at ?? NOW).toISOString()
  await db
    .prepare(
      `INSERT INTO ai_expected_receipts (
         id, user_id, batch_id, expense_key, file_name, created_at, received_at
       ) VALUES (?, ?, ?, 'expense-1', 'a.jpg', ?, ?)`,
    )
    .bind(id, user, batch, at, row.received ? at : null)
    .run()
}

async function addFile(id: string, user = 'user-1', deletedAt: string | null = null) {
  await db
    .prepare(
      `INSERT INTO receipt_files (id, user_id, content_type, byte_size, created_at, deleted_at)
       VALUES (?, ?, 'image/jpeg', 8, '2026-01-01T00:00:00.000Z', ?)`,
    )
    .bind(id, user, deletedAt)
    .run()
}

async function addBatch(id: string, user = 'user-1'): Promise<void> {
  await db
    .prepare(
      `INSERT INTO ai_batches (id, user_id, connection_id, client_name, summary, created_at)
       VALUES (?, ?, 'connection-1', 'Example AI', 'Add receipts', ?)`,
    )
    .bind(id, user, NOW.toISOString())
    .run()
}

const idsLeft = async (): Promise<string[]> =>
  (
    await db.prepare('SELECT id FROM ai_expected_receipts ORDER BY id').bind().all<{ id: string }>()
  ).results.map((row) => row.id)

const filesDeleted = async (): Promise<Record<string, string | null>> => {
  const { results } = await db
    .prepare('SELECT id, deleted_at FROM receipt_files')
    .bind()
    .all<{ id: string; deleted_at: string | null }>()
  return Object.fromEntries(results.map((file) => [file.id, file.deleted_at]))
}

describe('eraseOldExpected', () => {
  it('erases rows over 30 days old, also received ones, and leaves younger ones', async () => {
    // #given
    await addRow({ id: 'old', at: EXPIRED })
    await addRow({ id: 'old-of-another', user: 'user-2', at: EXPIRED })
    await addRow({ id: 'old-received', at: EXPIRED, received: true })
    await addRow({ id: 'young', at: EXPIRES })
    await addRow({ id: 'young-received', at: EXPIRES, received: true })

    // #when
    await eraseOldExpected(db, NOW)

    // #then
    expect(await idsLeft()).toEqual(['young', 'young-received'])
  })

  it('marks only the files of erased rows that weren’t received as deleted', async () => {
    // #given
    const earlier = '2026-03-02T00:00:00.000Z'
    await addRow({ id: 'old', at: EXPIRED })
    await addRow({ id: 'old-deleted', at: EXPIRED })
    await addRow({ id: 'old-received', at: EXPIRED, received: true })
    await addRow({ id: 'young' })
    await addRow({ id: 'of-another', at: EXPIRED })
    for (const id of ['old', 'old-received', 'young', 'unrelated']) await addFile(id)
    await addFile('old-deleted', 'user-1', earlier)
    await addFile('of-another', 'user-2')

    // #when
    await eraseOldExpected(db, NOW)

    // #then
    expect(await filesDeleted()).toEqual({
      old: NOW.toISOString(),
      'old-deleted': earlier,
      'old-received': null,
      young: null,
      unrelated: null,
      'of-another': null,
    })
  })

  it('looks files up by their ID', async () => {
    // #given
    const steps: string[] = []
    const explaining = {
      prepare: (sql: string) => ({
        bind: (...values: unknown[]) => db.prepare(`EXPLAIN QUERY PLAN ${sql}`).bind(...values),
      }),
      batch: async (statements: D1PreparedStatement[]) => {
        for (const statement of statements) {
          const { results } = await statement.all<{ detail: string }>()
          steps.push(...results.map((row) => row.detail))
        }
      },
    } as unknown as D1Database

    // #when
    await eraseOldExpected(explaining, NOW)

    // #then
    expect(steps.join()).toContain('SEARCH receipt_files USING INDEX')
    expect(steps.join()).not.toContain('SCAN')
  })
})

describe('waiting_receipts', () => {
  it('counts the rows of the batch without a file that are under 30 days old', async () => {
    // #given
    await addBatch('batch-1')
    await addBatch('batch-2')
    await addRow({ id: 'a', at: EXPIRES })
    await addRow({ id: 'b' })
    await addRow({ id: 'expired', at: EXPIRED })
    await addRow({ id: 'received', received: true })
    await addRow({ id: 'of-another', user: 'user-2' })
    await addRow({ id: 'c', batch: 'batch-2' })

    // #when
    const { batches } = await listBatches(db, 'user-1', { now: NOW })

    // #then
    expect(batches.map((batch) => [batch.id, batch.waiting_receipts])).toEqual([
      ['batch-2', 1],
      ['batch-1', 2],
    ])
    expect(await getBatch(db, 'user-1', 'batch-1', NOW)).toMatchObject({
      changes: 0,
      not_undone: 0,
      waiting_receipts: 2,
      can_undo: true,
    })
  })

  it('doesn’t multiply the changes of a batch', async () => {
    // #given
    await addBatch('batch-1')
    for (const id of ['a', 'b', 'c']) await addRow({ id })
    await db
      .prepare(
        `INSERT INTO ai_batch_changes (batch_id, table_name, record_id)
         VALUES ('batch-1', 'expenses', 'x'), ('batch-1', 'expenses', 'y')`,
      )
      .bind()
      .run()

    // #then
    expect(await getBatch(db, 'user-1', 'batch-1', NOW)).toMatchObject({
      changes: 2,
      not_undone: 2,
      waiting_receipts: 3,
    })
  })
})
