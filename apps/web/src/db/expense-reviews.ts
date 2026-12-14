import { buyAgainChoices, type ExpenseReview } from '../lib/expense-review.js'
import type { Database } from './interface.js'
import { logSyncEntry } from './queries.js'

export interface ExpenseReviewRecord extends ExpenseReview {
  id: string
  updated_at: string
}

export type ExpenseReviewPatch = Partial<ExpenseReview>

type ExpenseOccurrence = { id: string; source_expense_id: string | null; date: string }

export function expenseReviewId(expense: ExpenseOccurrence): string {
  return expense.source_expense_id ? `${expense.source_expense_id}:${expense.date}` : expense.id
}

// A recurring charge may arrive before the device generates its expense row.
// Key it by series and date so older, locally generated expense IDs still work.
export async function applyExpenseReview(
  db: Database,
  data: { id: string; updated_at: string } & ExpenseReviewPatch,
): Promise<void> {
  const { id, updated_at, buy_again, planned_uses, actual_uses } = data
  if (
    typeof id !== 'string' ||
    typeof updated_at !== 'string' ||
    (buy_again != null && !buyAgainChoices.includes(buy_again)) ||
    (planned_uses != null && (!Number.isSafeInteger(planned_uses) || planned_uses < 1)) ||
    (actual_uses != null && (!Number.isSafeInteger(actual_uses) || actual_uses < 0))
  ) {
    throw new Error('Check the answer and use counts before saving.')
  }
  const fields = Object.entries({ buy_again, planned_uses, actual_uses }).filter(
    ([, value]) => value !== undefined,
  )
  if (fields.length === 0) return
  await db.execute(
    `INSERT INTO expense_reviews (id, updated_at, ${fields.map(([key]) => key).join(', ')})
     VALUES (?, ?, ${fields.map(() => '?').join(', ')})
     ON CONFLICT(id) DO UPDATE SET updated_at = excluded.updated_at,
       ${fields.map(([key]) => `${key} = excluded.${key}`).join(', ')}`,
    [id, updated_at, ...fields.map(([, value]) => value)],
  )
}

export async function logExpenseReview(
  db: Database,
  userId: string,
  data: { id: string; updated_at: string } & ExpenseReviewPatch,
): Promise<void> {
  await logSyncEntry(db, userId, 'expense_reviews', data.id, 'update', data)
}

export async function saveExpenseReview(
  db: Database,
  userId: string,
  expense: ExpenseOccurrence,
  change: ExpenseReviewPatch | 'increment',
): Promise<ExpenseReviewRecord> {
  const id = expenseReviewId(expense)
  let saved!: ExpenseReviewRecord
  await db.transaction(async (tx) => {
    const [live] = await tx.query<ExpenseOccurrence>(
      `SELECT e.id, e.source_expense_id, e.date
       FROM expenses e JOIN panels p ON e.panel_id = p.id JOIN routes r ON p.route_id = r.id
       WHERE e.id = ? AND r.user_id = ? AND e.deleted_at IS NULL`,
      [expense.id, userId],
    )
    if (!live || expenseReviewId(live) !== id) {
      throw new Error('This expense changed. Open it again to see the latest version.')
    }
    const [previous] = await tx.query<ExpenseReviewRecord>(
      'SELECT * FROM expense_reviews WHERE id = ?',
      [id],
    )
    const patch =
      change === 'increment' ? { actual_uses: (previous?.actual_uses ?? 0) + 1 } : change
    const data = { id, updated_at: new Date().toISOString(), ...patch }
    await applyExpenseReview(tx, data)
    await logExpenseReview(tx, userId, data)
    const [review] = await tx.query<ExpenseReviewRecord>(
      'SELECT * FROM expense_reviews WHERE id = ?',
      [id],
    )
    saved = review
  })
  return saved
}
