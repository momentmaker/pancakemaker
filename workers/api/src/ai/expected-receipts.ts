import { OPEN_BATCH_ID, openBatchValues, type OpenBatch } from './open-batch.js'

export const EXPECTED_DAYS = 30

/** A receipt file that an AI said would follow. Its ID becomes the ID of the receipt. */
export interface ExpectedReceipt {
  id: string
  batch_id: string | null // null before a new one is saved
  expense_key: string
  file_name: string
  vendor: string | null
  receipt_date: string | null
  total: number | null // cents
  currency: string | null
  is_extra: 0 | 1
  received_at: string | null
}

/** Rows created before this are erased by the daily job. */
export const expectedCutoff = (now: Date): string =>
  new Date(now.getTime() - EXPECTED_DAYS * 24 * 60 * 60 * 1000).toISOString()

/** How many files the batch "b" of a query waits for. */
export const waitingCount = (condition = ''): string =>
  `(SELECT COUNT(*) FROM ai_expected_receipts r
    WHERE r.batch_id = b.id AND r.user_id = b.user_id AND r.received_at IS NULL ${condition})`

const COLUMNS = `r.id, r.batch_id, r.expense_key, r.file_name, r.vendor, r.receipt_date, r.total,
  r.currency, r.is_extra, r.received_at`

/** What was asked for these expenses, oldest first, whether its file has arrived or not. */
export async function findExpected(
  db: D1Database,
  userId: string,
  expenseKeys: string[],
): Promise<ExpectedReceipt[]> {
  const { results } = await db
    .prepare(
      `SELECT ${COLUMNS} FROM ai_expected_receipts r
       WHERE r.user_id = ? AND r.expense_key IN (SELECT value FROM json_each(?))
       ORDER BY r.created_at, r.id`,
    )
    .bind(userId, JSON.stringify(expenseKeys))
    .all<ExpectedReceipt>()
  return results
}

export interface AcceptedReceipt extends ExpectedReceipt {
  batch_id: string
  connection_id: string // of the batch, which can differ from the one that sends the file
}

/** The row, while its batch accepts files, whether its own has arrived or not. */
export function findAccepted(
  db: D1Database,
  { userId, id, now }: { userId: string; id: string; now: Date },
): Promise<AcceptedReceipt | null> {
  return db
    .prepare(
      `SELECT ${COLUMNS}, b.connection_id
       FROM ai_expected_receipts r JOIN ai_batches b ON b.id = r.batch_id AND b.user_id = r.user_id
       WHERE r.id = ? AND r.user_id = ? AND r.created_at >= ? AND b.undone_at IS NULL`,
    )
    .bind(id, userId, expectedCutoff(now))
    .first<AcceptedReceipt>()
}

/** What a batch waits for, in the order it was asked for. */
export async function listWaiting(
  db: D1Database,
  { userId, batch, now }: { userId: string; batch: string; now: Date },
): Promise<ExpectedReceipt[]> {
  const { results } = await db
    .prepare(
      `SELECT ${COLUMNS} FROM ai_expected_receipts r
       WHERE r.batch_id = ? AND r.user_id = ? AND r.received_at IS NULL AND r.created_at >= ?
       ORDER BY r.created_at, r.rowid`,
    )
    .bind(batch, userId, expectedCutoff(now))
    .all<ExpectedReceipt>()
  return results
}

export function markReceived(
  db: D1Database,
  { userId, id, now }: { userId: string; id: string; now: Date },
): D1PreparedStatement {
  return db
    .prepare('UPDATE ai_expected_receipts SET received_at = ? WHERE id = ? AND user_id = ?')
    .bind(now.toISOString(), id, userId)
}

/**
 * Adds the rows, or updates those that still wait, and starts their days again. A row that the
 * daily job erased since it was read is added again under the same ID.
 */
export function putExpected(
  db: D1Database,
  batch: OpenBatch,
  receipts: ExpectedReceipt[],
  now: Date,
): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO ai_expected_receipts (
         id, user_id, batch_id, expense_key, file_name, vendor, receipt_date, total, currency,
         is_extra, created_at
       )
       SELECT json_extract(value, '$.id'), ?, ${OPEN_BATCH_ID},
              json_extract(value, '$.expense_key'), json_extract(value, '$.file_name'),
              json_extract(value, '$.vendor'), json_extract(value, '$.receipt_date'),
              json_extract(value, '$.total'), json_extract(value, '$.currency'),
              json_extract(value, '$.is_extra'), ?
       FROM json_each(?) WHERE true
       ON CONFLICT(id) DO UPDATE SET
         batch_id = excluded.batch_id, file_name = excluded.file_name, vendor = excluded.vendor,
         receipt_date = excluded.receipt_date, total = excluded.total,
         currency = excluded.currency, is_extra = excluded.is_extra,
         created_at = excluded.created_at
       WHERE user_id = excluded.user_id AND received_at IS NULL`,
    )
    .bind(batch.userId, ...openBatchValues(batch), now.toISOString(), JSON.stringify(receipts))
}

// A file can be there without its receipt when saving the receipt failed. Nothing else would ever
// erase it.
const removeFilesOfWaiting = (db: D1Database, which: string): D1PreparedStatement =>
  db.prepare(
    `UPDATE receipt_files SET deleted_at = ?
     FROM ai_expected_receipts r
     WHERE r.id = receipt_files.id AND r.user_id = receipt_files.user_id
       AND r.received_at IS NULL AND receipt_files.deleted_at IS NULL AND ${which}`,
  )

/** Stops waiting for the files of a batch. */
export function eraseWaiting(
  db: D1Database,
  { userId, batch, now }: { userId: string; batch: string; now: Date },
): D1PreparedStatement[] {
  return [
    removeFilesOfWaiting(db, 'r.batch_id = ? AND r.user_id = ?').bind(
      now.toISOString(),
      batch,
      userId,
    ),
    db
      .prepare(
        `DELETE FROM ai_expected_receipts
         WHERE batch_id = ? AND user_id = ? AND received_at IS NULL`,
      )
      .bind(batch, userId),
  ]
}

/** Stops waiting for these files, because others are expected in their place. */
export function eraseReplaced(
  db: D1Database,
  { userId, ids, now }: { userId: string; ids: string[]; now: Date },
): D1PreparedStatement[] {
  if (ids.length === 0) return []
  const which = 'r.user_id = ? AND r.id IN (SELECT value FROM json_each(?))'
  const values = [userId, JSON.stringify(ids)]
  return [
    removeFilesOfWaiting(db, which).bind(now.toISOString(), ...values),
    db
      .prepare(`DELETE FROM ai_expected_receipts AS r WHERE ${which} AND r.received_at IS NULL`)
      .bind(...values),
  ]
}

/** Stops waiting for the files of these expenses, except for extra ones. */
export function eraseWaitingFor(
  db: D1Database,
  { userId, expenseKeys, now }: { userId: string; expenseKeys: string[]; now: Date },
): D1PreparedStatement[] {
  const which = `r.user_id = ? AND r.is_extra = 0
    AND r.expense_key IN (SELECT value FROM json_each(?))`
  const keys = JSON.stringify(expenseKeys)
  return [
    removeFilesOfWaiting(db, which).bind(now.toISOString(), userId, keys),
    db
      .prepare(`DELETE FROM ai_expected_receipts AS r WHERE ${which} AND r.received_at IS NULL`)
      .bind(userId, keys),
  ]
}

/** For everyone, and also what was received. */
export async function eraseOldExpected(db: D1Database, now: Date): Promise<void> {
  const cutoff = expectedCutoff(now)
  await db.batch([
    removeFilesOfWaiting(db, 'r.created_at < ?').bind(now.toISOString(), cutoff),
    db.prepare('DELETE FROM ai_expected_receipts WHERE created_at < ?').bind(cutoff),
  ])
}
