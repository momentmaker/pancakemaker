import { EXPENSE_KEY_SQL } from './expense-key.js'
import type { Database } from './interface.js'
import { EXPENSE_TAGS_SQL, type ExportRange } from './queries.js'
import type { ReceiptRow } from './receipts.js'

export type TaxReceipt = Pick<ReceiptRow, 'id' | 'content_type' | 'byte_size' | 'vendor'>

export interface TaxExpense {
  id: string
  source_expense_id: string | null
  key: string
  date: string
  amount: number
  currency: string
  category: string
  route_type: 'personal' | 'business'
  description: string
  tags: string
  receipts: TaxReceipt[]
}

async function getReceiptsByExpense(db: Database): Promise<Map<string, TaxReceipt[]>> {
  const rows = await db.query<TaxReceipt & { expense_key: string }>(
    `SELECT expense_key, id, content_type, byte_size, vendor FROM receipts
     WHERE expense_key IS NOT NULL AND deleted_at IS NULL
     ORDER BY created_at, id`,
  )
  const byExpense = new Map<string, TaxReceipt[]>()
  for (const { expense_key: key, ...receipt } of rows) {
    byExpense.set(key, [...(byExpense.get(key) ?? []), receipt])
  }
  return byExpense
}

/** All Business expenses and the Personal ones tagged +deductible, oldest first. */
export async function getTaxExpenses(
  db: Database,
  userId: string,
  range: ExportRange = {},
): Promise<TaxExpense[]> {
  const from = range.from || null
  const to = range.to || null
  const expenses = await db.query<Omit<TaxExpense, 'receipts'>>(
    `SELECT
       e.id,
       e.source_expense_id,
       ${EXPENSE_KEY_SQL} AS key,
       e.date,
       e.amount,
       e.currency,
       c.name AS category,
       r.type AS route_type,
       COALESCE(e.description, '') AS description,
       ${EXPENSE_TAGS_SQL} AS tags
     FROM expenses e
     JOIN panels p ON e.panel_id = p.id
     JOIN categories c ON e.category_id = c.id
     JOIN routes r ON p.route_id = r.id
     WHERE r.user_id = ? AND e.deleted_at IS NULL
       AND (? IS NULL OR e.date >= ?)
       AND (? IS NULL OR e.date <= ?)
       AND (r.type = 'business' OR EXISTS (
         SELECT 1 FROM expense_tags et JOIN tags t ON t.id = et.tag_id
         WHERE et.expense_id = e.id AND LOWER(t.name) = 'deductible'
       ))
     ORDER BY e.date, e.created_at, e.id`,
    [userId, from, from, to, to],
  )
  const receipts = await getReceiptsByExpense(db)
  return expenses.map((expense) => ({ ...expense, receipts: receipts.get(expense.key) ?? [] }))
}
