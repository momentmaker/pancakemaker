import { EXPENSE_KEY_SQL } from './expense-key.js'
import type { Database } from './interface.js'

// The highest day that is in every month, and that the database takes.
export const MAX_RECURRENCE_DAY = 28

// The deleted_at of a charge that is gone only because its series has no place for it: the series
// ended before it, or its month has another charge. Each device works that out for itself, so the
// charge can come back when the series changes. Nothing was really deleted at this time, and older
// versions and backups take it like any other.
export const OUT_OF_SERIES = '1970-01-01T00:00:00.000Z'

const IS_PAST_END = `EXISTS (
  SELECT 1 FROM expenses original
  WHERE original.id = expenses.source_expense_id AND expenses.date > original.recurrence_end_date
)`

const IS_REMOVED = `(e.deleted_at IS NOT NULL AND e.deleted_at <> '${OUT_OF_SERIES}')`

const HAS_PERSONS_CHANGES = `(
  e.updated_at <> e.created_at OR ${IS_REMOVED}
  OR EXISTS (SELECT 1 FROM expense_tags tag WHERE tag.expense_id = e.id)
  OR EXISTS (
    SELECT 1 FROM receipts r WHERE r.expense_key = ${EXPENSE_KEY_SQL} AND r.deleted_at IS NULL
  )
  OR EXISTS (
    SELECT 1 FROM expense_reviews review WHERE review.id = ${EXPENSE_KEY_SQL}
      AND COALESCE(review.buy_again, review.planned_uses, review.actual_uses) IS NOT NULL
  )
)`

/** The day that a series repeats on, given its first charge `original`. */
export const DAY_OF_SERIES =
  'COALESCE(original.recurrence_day, CAST(substr(original.date, 9) AS INTEGER))'

// The one that counts in its month comes first: one that the person changed or removed, or else one
// for the day of the series. A charge for day 29 to 31 is stored without its day.
const CHARGES_OF_MONTH = `(
  PARTITION BY e.source_expense_id, substr(e.date, 1, 7)
  ORDER BY ${HAS_PERSONS_CHANGES} DESC,
    e.recurrence_day IS CASE WHEN ${DAY_OF_SERIES} <= ${MAX_RECURRENCE_DAY} THEN ${DAY_OF_SERIES} END DESC,
    e.date DESC, e.id
)`

/**
 * The IDs of the charges that a month has too many of. When a series moves to another day, a device
 * that doesn't know it yet can still add a charge for the old one. Charges for the same day are left
 * alone, because older versions could add one twice, and past months don't change.
 */
export const EXTRA_CHARGES = `SELECT id FROM (
  SELECT e.id, e.recurrence_day, ${HAS_PERSONS_CHANGES} AS is_changed,
    FIRST_VALUE(e.recurrence_day) OVER ${CHARGES_OF_MONTH} AS day_that_counts
  FROM expenses original JOIN expenses e ON e.source_expense_id = original.id
  WHERE original.recurrence_end_date IS NULL OR e.date <= original.recurrence_end_date
    OR ${IS_REMOVED}
) WHERE recurrence_day IS NOT day_that_counts AND NOT is_changed`

// The first condition keeps SQLite from reading every expense that isn't a charge of a series.
const IS_CHARGE = "source_expense_id > ''"
const IS_OUT = `(${IS_PAST_END} OR id IN (${EXTRA_CHARGES}))`
const IS_IN_RECURRING_PANEL = `source_expense_id IN (
  SELECT original.id FROM expenses original JOIN panels panel ON panel.id = original.panel_id
  WHERE panel.recurrence_type IS NOT NULL
)`

/**
 * Removes the charges that their series has no place for, and brings them back when it does.
 * Version 1.14.0 left those alone whose first charge wasn't in a recurring panel, so they still
 * show. Returns how many it removed and brought back.
 */
export async function applySeriesRules(db: Database): Promise<number> {
  const changed = await db.query<{ id: string; deleted_at: string | null }>(
    `SELECT id, deleted_at FROM expenses WHERE ${IS_CHARGE}
       AND (deleted_at = ? OR (deleted_at IS NULL AND ${IS_IN_RECURRING_PANEL}))
       AND (deleted_at IS NULL) = ${IS_OUT}`,
    [OUT_OF_SERIES],
  )
  if (changed.length === 0) return 0
  // The person can remove one of them in the meantime.
  await db.execute(
    `UPDATE expenses SET deleted_at = CASE WHEN deleted_at IS NULL THEN ? END
     WHERE (id, COALESCE(deleted_at, '')) IN (
       SELECT json_extract(value, '$.id'), COALESCE(json_extract(value, '$.deleted_at'), '')
       FROM json_each(?)
     )`,
    [OUT_OF_SERIES, JSON.stringify(changed)],
  )
  return changed.length
}
