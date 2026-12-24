import type { Database } from './interface.js'
import { logSyncEntry, type ExpenseRow } from './queries.js'

// Only a stop and its undo send the end of a series, and only a change of its day sends the day.
// With an edit, a device that doesn't know of either yet would take it back everywhere.
export async function logExpenseChange(
  db: Database,
  userId: string,
  { recurrence_end_date: _end, recurrence_day: _day, ...changed }: ExpenseRow,
): Promise<void> {
  await logSyncEntry(db, userId, 'expenses', changed.id, 'update', changed)
}

export async function logSeriesEnd(
  db: Database,
  userId: string,
  { id, recurrence_end_date, updated_at }: ExpenseRow,
): Promise<void> {
  await logSyncEntry(db, userId, 'expenses', id, 'update', { id, recurrence_end_date, updated_at })
}

export async function logRecurrenceDay(
  db: Database,
  userId: string,
  { id, recurrence_day, updated_at }: ExpenseRow,
): Promise<void> {
  await logSyncEntry(db, userId, 'expenses', id, 'update', { id, recurrence_day, updated_at })
}
