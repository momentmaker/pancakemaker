import { EXPENSE_KEY_SQL } from '@pancakemaker/ledger/expense-key'
import type { Database } from '@pancakemaker/ledger/interface'
import { OUT_OF_SERIES } from '@pancakemaker/ledger/series-rules'

export interface SeenExpense {
  deleted: number
  amount: number
  description: string | null
  date: string
  category_id: string
  panel_id: string
  tags: string | null
  review: string | null
  receipts: string | null // the live ones
  source_expense_id: string | null
  is_past_end: number // its series was stopped before it
  is_out_of_series: number // nobody deleted it, but its series has no place for it
}

export interface SeenCategory {
  name: string
  color: string
}

export interface SeenRows {
  expenses: Map<string, SeenExpense>
  categories: Map<string, SeenCategory>
  panels: Set<string>
}

const FIELDS_OF_DELETED = ['deleted', 'amount', 'description', 'date'] as const

/** What the person and the AI can change of an expense. */
export const FIELDS = [
  ...FIELDS_OF_DELETED,
  'category_id',
  'panel_id',
  'tags',
  'review',
  'receipts',
] as const

export type Field = (typeof FIELDS)[number]

// A deleted expense can still move with its series or its category, which nobody sees. Receipts are
// looked at by themselves, in trackLastReceiptWriter.
export const comparedFields = (expense: SeenExpense): readonly Field[] =>
  expense.deleted ? FIELDS_OF_DELETED : FIELDS.filter((field) => field !== 'receipts')

export const isSame = (
  a: SeenExpense,
  b: SeenExpense,
  fields: readonly Field[] = comparedFields(a),
): boolean => a.deleted === b.deleted && fields.every((field) => a[field] === b[field])

export const isSameCategory = (a: SeenCategory, b: SeenCategory): boolean =>
  a.name === b.name && a.color === b.color

export async function readSeenRows(db: Database): Promise<SeenRows> {
  const expenses = await db.query<SeenExpense & { id: string }>(
    `SELECT e.id, e.deleted_at IS NOT NULL AS deleted, e.amount, e.description, e.date,
            e.category_id, e.panel_id, e.source_expense_id,
            COALESCE(e.date > original.recurrence_end_date, 0) AS is_past_end,
            COALESCE(e.deleted_at = '${OUT_OF_SERIES}', 0) AS is_out_of_series,
            (SELECT GROUP_CONCAT(name) FROM (
               SELECT DISTINCT LOWER(t.name) AS name FROM expense_tags et
               JOIN tags t ON t.id = et.tag_id WHERE et.expense_id = e.id ORDER BY 1)) AS tags,
            (SELECT JSON_ARRAY(buy_again, planned_uses, actual_uses) FROM expense_reviews
             WHERE id = ${EXPENSE_KEY_SQL}
               AND COALESCE(buy_again, planned_uses, actual_uses) IS NOT NULL) AS review,
            (SELECT GROUP_CONCAT(id) FROM (
               SELECT id FROM receipts WHERE expense_key = ${EXPENSE_KEY_SQL}
               AND deleted_at IS NULL ORDER BY id)) AS receipts
     FROM expenses e LEFT JOIN expenses original ON original.id = e.source_expense_id`,
  )
  const categories = await db.query<SeenCategory & { id: string }>(
    'SELECT id, name, color FROM categories',
  )
  const panels = await db.query<{ id: string }>('SELECT id FROM panels')
  return {
    expenses: new Map(expenses.map(({ id, ...expense }) => [id, expense])),
    categories: new Map(categories.map(({ id, ...category }) => [id, category])),
    panels: new Set(panels.map(({ id }) => id)),
  }
}
