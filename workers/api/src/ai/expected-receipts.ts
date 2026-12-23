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

/** What was asked for these expenses, oldest first, whether its file has arrived or not. */
export async function findExpected(
  db: D1Database,
  userId: string,
  expenseKeys: string[],
): Promise<ExpectedReceipt[]> {
  const { results } = await db
    .prepare(
      `SELECT id, batch_id, expense_key, file_name, vendor, receipt_date, total, currency,
              is_extra, received_at
       FROM ai_expected_receipts
       WHERE user_id = ? AND expense_key IN (SELECT value FROM json_each(?))
       ORDER BY created_at, id`,
    )
    .bind(userId, JSON.stringify(expenseKeys))
    .all<ExpectedReceipt>()
  return results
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

/** For everyone, and also what was received. */
export async function eraseOldExpected(db: D1Database, now: Date): Promise<void> {
  const cutoff = expectedCutoff(now)
  await db.batch([
    removeFilesOfWaiting(db, 'r.created_at < ?').bind(now.toISOString(), cutoff),
    db.prepare('DELETE FROM ai_expected_receipts WHERE created_at < ?').bind(cutoff),
  ])
}
