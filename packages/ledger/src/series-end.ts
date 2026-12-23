import type { Database } from './interface.js'
import { changeReceipt } from './receipts.js'

// In deleted_at instead of a time, for a charge that is gone only because its series ended
// before it. Each device works that out for itself, so it can come back when the end changes.
export const PAST_END = 'past-end'

/** Removes the charges past the end of their series, and brings them back when it goes on. */
export async function applySeriesEnds(db: Database): Promise<void> {
  const isPastEnd = `EXISTS (
    SELECT 1 FROM expenses original
    WHERE original.id = expenses.source_expense_id AND expenses.date > original.recurrence_end_date
  )`
  // The first condition keeps SQLite from reading every expense that isn't a charge of a series.
  const isCharge = "source_expense_id > ''"
  await db.execute(
    `UPDATE expenses SET deleted_at = ? WHERE ${isCharge} AND deleted_at IS NULL AND ${isPastEnd}`,
    [PAST_END],
  )
  await db.execute(
    `UPDATE expenses SET deleted_at = NULL
     WHERE ${isCharge} AND deleted_at = ? AND NOT ${isPastEnd}`,
    [PAST_END],
  )
}

// Another device can add a receipt before it knows that the series was stopped.
export async function unlinkReceiptsPastEnd(db: Database): Promise<void> {
  const receipts = await db.query<{ id: string; user_id: string }>(
    `SELECT receipt.id, route.user_id FROM receipts receipt
     JOIN expenses charge
       ON receipt.expense_key = charge.source_expense_id || ':' || charge.date
     JOIN expenses original
       ON original.id = charge.source_expense_id AND charge.date > original.recurrence_end_date
     JOIN panels panel ON panel.id = charge.panel_id
     JOIN routes route ON route.id = panel.route_id
     WHERE receipt.deleted_at IS NULL ORDER BY receipt.id`,
  )
  for (const { id, user_id } of receipts) {
    await changeReceipt(db, user_id, id, { expense_key: null })
  }
}
