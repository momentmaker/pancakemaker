import type { Database } from './interface.js'
import { logSyncEntry, type ExpenseRow } from './queries.js'

// Only a stop and its undo send the end of a series. With an edit, a device that doesn't know
// yet that the series was stopped would start it again everywhere.
export async function logExpenseChange(
  db: Database,
  userId: string,
  { recurrence_end_date: _, ...changed }: ExpenseRow,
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
