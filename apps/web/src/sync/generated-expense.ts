import type { Database } from '../db/interface.js'
import type { ExpenseRow } from '../db/queries.js'

function isUntouched(row: ExpenseRow): boolean {
  return row.updated_at === row.created_at && row.deleted_at === null
}

async function placeFor(
  db: Database,
  row: ExpenseRow,
  original: ExpenseRow,
): Promise<Pick<ExpenseRow, 'panel_id' | 'category_id'>> {
  const groups = await db.query(
    'SELECT 1 FROM panels p, categories c WHERE p.id = ? AND c.id = ?',
    [row.panel_id, row.category_id],
  )
  const { panel_id, category_id } = groups.length > 0 ? row : original
  return { panel_id, category_id }
}

// Every device sends the occurrences it generated, and two can generate the same one from
// different prices. All of them must keep the same row whatever the order it arrives in: an
// edited or deleted one, or else the one generated first.
export async function applyGeneratedExpense(db: Database, row: ExpenseRow): Promise<void> {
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
  if (existing) {
    if (existing.id !== row.id || !isUntouched(existing)) return
    if (isUntouched(row) && row.created_at >= existing.created_at) return
  }

  const values = { ...row, ...(await placeFor(db, row, original)) }
  const columns = Object.keys(values)
  await db.execute(
    `INSERT INTO expenses (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})
     ON CONFLICT(id) DO UPDATE SET ${columns.map((c) => `${c} = excluded.${c}`).join(', ')}`,
    Object.values(values),
  )
}
