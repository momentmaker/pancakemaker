import { totalIn, type Rates } from '../lib/receipt-draft'
import { EXPENSE_KEY_SQL } from '@pancakemaker/ledger/expense-key'
import type { Database } from '@pancakemaker/ledger/interface'
import type { ReceiptRow } from '@pancakemaker/ledger/receipts'

const DAYS_APART = 5
const FOREIGN_TOLERANCE = 0.05
const MOST_OFFERED = 5

export interface ReceiptMatch {
  id: string
  expense_key: string
  amount: number
  currency: string
  date: string
  description: string | null
  category_name: string
}

export interface VendorHistory {
  description: string
  category_id: string
}

export async function findReceiptMatches(
  db: Database,
  userId: string,
  receipt: ReceiptRow,
  rates: Rates,
  waitingKeys: string[],
): Promise<ReceiptMatch[]> {
  if (receipt.total === null || !receipt.currency || !receipt.receipt_date) return []
  const nearby = await db.query<ReceiptMatch>(
    `SELECT e.id, ${EXPENSE_KEY_SQL} AS expense_key, e.amount, e.currency, e.date, e.description,
            c.name AS category_name
     FROM expenses e
     JOIN categories c ON c.id = e.category_id
     JOIN routes r ON r.id = c.route_id
     WHERE r.user_id = ? AND e.deleted_at IS NULL
       AND ABS(julianday(e.date) - julianday(?)) <= ?
       AND NOT EXISTS (
         SELECT 1 FROM receipts x WHERE x.deleted_at IS NULL AND x.expense_key = ${EXPENSE_KEY_SQL}
       )
     ORDER BY ABS(julianday(e.date) - julianday(?)), e.date, e.created_at, e.id`,
    [userId, receipt.receipt_date, DAYS_APART, receipt.receipt_date],
  )
  return nearby
    .filter((expense) => {
      if (waitingKeys.includes(expense.expense_key)) return false
      const expected = totalIn(receipt, expense.currency, rates)
      if (expected === null) return false
      const tolerance = expense.currency === receipt.currency ? 0 : expected * FOREIGN_TOLERANCE
      return Math.abs(expense.amount - expected) <= tolerance
    })
    .slice(0, MOST_OFFERED)
}

export async function getVendorHistory(db: Database): Promise<VendorHistory[]> {
  return db.query<VendorHistory>(
    `SELECT x.vendor AS description, e.category_id
     FROM receipts x JOIN expenses e ON x.expense_key = ${EXPENSE_KEY_SQL}
     WHERE x.deleted_at IS NULL AND e.deleted_at IS NULL AND x.vendor IS NOT NULL`,
  )
}

/** The live expense of each receipt, by receipt ID. */
export async function getExpensesOf(
  db: Database,
  userId: string,
  receiptIds: string[],
): Promise<Map<string, string>> {
  const rows = await db.query<{ receipt_id: string; expense_id: string }>(
    `SELECT x.id AS receipt_id, e.id AS expense_id
     FROM receipts x
     JOIN expenses e ON x.expense_key = ${EXPENSE_KEY_SQL}
     JOIN categories c ON c.id = e.category_id
     JOIN routes r ON r.id = c.route_id
     WHERE r.user_id = ? AND e.deleted_at IS NULL
       AND x.id IN (${receiptIds.map(() => '?').join(', ')})`,
    [userId, ...receiptIds],
  )
  return new Map(rows.map((row) => [row.receipt_id, row.expense_id]))
}
