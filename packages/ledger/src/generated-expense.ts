import type { Database } from './interface.js'
import { columnNames } from './column-names.js'
import type { ExpenseRow } from './queries.js'

function isUntouched(row: ExpenseRow): boolean {
  return row.updated_at === row.created_at && row.deleted_at === null
}

async function placeFor(
  db: Database,
  row: ExpenseRow,
  original: ExpenseRow,
): Promise<Pick<ExpenseRow, 'panel_id' | 'category_id'> | null> {
  const groups = await db.query(
    'SELECT 1 FROM panels p, categories c WHERE p.id = ? AND c.id = ?',
    [row.panel_id, row.category_id],
  )
  // The series was deleted with the category or panel this occurrence was generated in.
  if (groups.length === 0 && original.deleted_at !== null) return null
  const { panel_id, category_id } = groups.length > 0 ? row : original
  return { panel_id, category_id }
}

// Occurrences logged by the update that began sending them can hold a price that was already
// out of date, so one of those never changes an amount the device shows.
function replaces(row: ExpenseRow, existing: ExpenseRow, beforeUpdate: boolean): boolean {
  if (isUntouched(row) !== isUntouched(existing)) return isUntouched(existing)
  if (!isUntouched(row)) return row.updated_at >= existing.updated_at
  if (beforeUpdate) return row.created_at === existing.created_at
  return row.created_at <= existing.created_at
}

// Every device sends the occurrences it generated, and two can generate the same one from
// different prices. All of them must keep the same row whatever the order it arrives in: the
// one edited or deleted last, or else the one generated first.
export async function applyGeneratedExpense(
  db: Database,
  row: ExpenseRow,
  beforeUpdate: boolean,
): Promise<void> {
  const [original] = await db.query<ExpenseRow>('SELECT * FROM expenses WHERE id = ?', [
    row.source_expense_id,
  ])
  if (!original) return
  const { recurrence_end_date: endDate } = original
  if (endDate !== null && row.date > endDate) return

  // Occurrences from before ids were derived from the date have another id for it.
  const [existing] = await db.query<ExpenseRow>(
    'SELECT * FROM expenses WHERE source_expense_id = ? AND date = ?',
    [row.source_expense_id, row.date],
  )
  if (existing && (existing.id !== row.id || !replaces(row, existing, beforeUpdate))) return
  const place = await placeFor(db, row, original)
  if (!place) return

  const values = { ...row, ...place }
  const columns = columnNames(values)
  await db.execute(
    `INSERT INTO expenses (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})
     ON CONFLICT(id) DO UPDATE SET ${columns.map((c) => `${c} = excluded.${c}`).join(', ')}`,
    Object.values(values),
  )
}
