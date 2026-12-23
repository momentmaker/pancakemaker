import { EXPENSE_KEY_SQL } from '@pancakemaker/ledger/expense-key'
import type { Database } from '@pancakemaker/ledger/interface'
import { getTagsForExpenses } from '@pancakemaker/ledger/lenses'
import { getExpenseReceipts } from '@pancakemaker/ledger/receipts'
import { LIVE_EXPENSES } from './reads.js'

export interface ExpenseSnapshot {
  date: string
  amount: number // cents
  currency: string
  description: string | null
  category_id: string
  category: string
  panel_id: string
  panel: string
  route: 'personal' | 'business'
  tags: string[]
  receipts: string[]
}

export interface CategorySnapshot {
  name: string
  color: string
  route: 'personal' | 'business'
}

export type Change =
  | { table: 'expenses'; id: string; before: ExpenseSnapshot | null; after: ExpenseSnapshot | null }
  | { table: 'categories'; id: string; before: null; after: CategorySnapshot }

export async function readExpense(db: Database, id: string): Promise<ExpenseSnapshot | null> {
  const [row] = await db.query<
    Omit<ExpenseSnapshot, 'tags' | 'receipts'> & { expense_key: string }
  >(
    `SELECT e.date, e.amount, e.currency, e.description,
            c.id AS category_id, c.name AS category, p.id AS panel_id, p.name AS panel,
            r.type AS route, ${EXPENSE_KEY_SQL} AS expense_key
     ${LIVE_EXPENSES}
     WHERE e.id = ? AND e.deleted_at IS NULL`,
    [id],
  )
  if (!row) return null
  const { expense_key, ...values } = row
  const tags = await getTagsForExpenses(db, [id])
  const receipts = await getExpenseReceipts(db, expense_key)
  return {
    ...values,
    tags: tags.get(id) ?? [],
    receipts: receipts.map((receipt) => receipt.id),
  }
}

export async function readCategory(db: Database, id: string): Promise<CategorySnapshot | null> {
  const [row] = await db.query<CategorySnapshot>(
    `SELECT c.name, c.color, r.type AS route
     FROM categories c JOIN routes r ON r.id = c.route_id WHERE c.id = ?`,
    [id],
  )
  return row ?? null
}

const COMPARED_VALUES = [
  'date',
  'amount',
  'currency',
  'description',
  'category_id',
  'panel_id',
  'route',
] as const

const isSameList = (a: string[], b: string[]): boolean =>
  a.length === b.length && a.every((value, index) => value === b[index])

// The category and panel names are left out, because either can be renamed.
export function isSameExpense(a: ExpenseSnapshot, b: ExpenseSnapshot): boolean {
  return (
    COMPARED_VALUES.every((field) => a[field] === b[field]) &&
    isSameList([...a.tags].sort(), [...b.tags].sort()) &&
    isSameList(a.receipts, b.receipts)
  )
}
