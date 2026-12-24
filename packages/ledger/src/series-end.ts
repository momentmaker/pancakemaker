import type { Database } from './interface.js'

// The deleted_at of a charge that is gone only because its series ended before it. Each device
// works that out for itself, so it can come back when the end changes. Nothing was really deleted
// at this time, and older versions and backups take it like any other.
export const PAST_END = '1970-01-01T00:00:00.000Z'

/**
 * Removes the charges past the end of their series, and brings them back when it goes on. Version
 * 1.14.0 left those alone whose first charge wasn't in a recurring panel, so they still show.
 */
export async function applySeriesEnds(db: Database): Promise<void> {
  const isPastEnd = `EXISTS (
    SELECT 1 FROM expenses original
    WHERE original.id = expenses.source_expense_id AND expenses.date > original.recurrence_end_date
  )`
  // The first condition keeps SQLite from reading every expense that isn't a charge of a series.
  const isCharge = "source_expense_id > ''"
  const isInRecurringPanel = `source_expense_id IN (
    SELECT original.id FROM expenses original JOIN panels panel ON panel.id = original.panel_id
    WHERE panel.recurrence_type IS NOT NULL
  )`
  await db.execute(
    `UPDATE expenses SET deleted_at = ?
     WHERE ${isCharge} AND deleted_at IS NULL AND ${isPastEnd} AND ${isInRecurringPanel}`,
    [PAST_END],
  )
  await db.execute(
    `UPDATE expenses SET deleted_at = NULL
     WHERE ${isCharge} AND deleted_at = ? AND NOT ${isPastEnd}`,
    [PAST_END],
  )
}
