import type { Database } from '@pancakemaker/ledger/interface'
import { logSyncEntry, softDeleteExpense } from '@pancakemaker/ledger/queries'
import { removeReceiptsWithExpenses } from '@pancakemaker/ledger/receipts'
import { saveNewExpense } from '@pancakemaker/ledger/save-expense'
import { draftExpense, type DraftTransaction } from '../lib/expense-import'

type ExpenseValues = NonNullable<ReturnType<typeof draftExpense>>

export interface ImportMatch {
  id: string
  date: string
  amount: number
  currency: string
  description: string | null
  panel_name: string
}

export function importMatchKey(expense: Pick<ExpenseValues, 'date' | 'amount' | 'currency'>) {
  return JSON.stringify([expense.date, expense.amount, expense.currency])
}

export async function findImportMatches(db: Database, userId: string, drafts: DraftTransaction[]) {
  const amounts = new Set<string>()
  const dates: string[] = []
  for (const row of drafts) {
    const expense = draftExpense(row)
    if (!expense) continue
    amounts.add(importMatchKey(expense))
    dates.push(expense.date)
  }
  dates.sort()
  const matches = new Map<string, ImportMatch[]>()
  if (dates.length === 0) return matches

  const expenses = await db.query<ImportMatch>(
    `SELECT e.id, e.date, e.amount, e.currency, e.description, p.name AS panel_name
     FROM expenses e JOIN panels p ON p.id = e.panel_id JOIN routes r ON r.id = p.route_id
     WHERE r.user_id = ? AND e.deleted_at IS NULL AND e.date BETWEEN ? AND ?
     ORDER BY e.date, e.id`,
    [userId, dates[0], dates[dates.length - 1]],
  )
  for (const expense of expenses) {
    const key = importMatchKey(expense)
    if (!amounts.has(key)) continue
    const sameAmount = matches.get(key) ?? []
    sameAmount.push(expense)
    matches.set(key, sameAmount)
  }
  return matches
}

interface SelectedExpense {
  row: DraftTransaction
  approvedMatchIds?: readonly string[]
  allowEarlierDraft?: boolean
}

export async function saveExpenseImport(
  db: Database,
  userId: string,
  destination: { panelId: string; categoryId: string },
  selected: SelectedExpense[],
) {
  const ids: string[] = []
  if (selected.length === 0) return ids
  await db.transaction(async (tx) => {
    const [panel] = await tx.query<{ currency: string }>(
      `SELECT p.currency FROM panels p
       JOIN routes r ON r.id = p.route_id JOIN categories c ON c.route_id = r.id
       WHERE r.user_id = ? AND p.id = ? AND c.id = ? AND p.is_archived = 0 AND p.recurrence_type IS NULL`,
      [userId, destination.panelId, destination.categoryId],
    )
    if (!panel)
      throw new Error('Choose an active, non-recurring panel and a category from the same route.')

    const existing = await findImportMatches(
      tx,
      userId,
      selected.map(({ row }) => row),
    )
    const savedKeys = new Set<string>()
    for (const { row, approvedMatchIds = [], allowEarlierDraft } of selected) {
      const expense = draftExpense(row)
      if (!expense) throw new Error(`${row.source}: check the date, currency, amount, and type.`)
      if (expense.currency !== panel.currency)
        throw new Error(`${row.source}: choose a panel in ${expense.currency}.`)
      const key = importMatchKey(expense)
      const newMatch = existing.get(key)?.some(({ id }) => !approvedMatchIds.includes(id))
      if (newMatch || (savedKeys.has(key) && !allowEarlierDraft)) {
        throw new Error(
          `${row.source}: a matching amount was found. Refresh the preview to review it.`,
        )
      }
      const saved = await saveNewExpense(
        tx,
        userId,
        { ...destination, ...expense },
        { parseTags: false },
      )
      savedKeys.add(key)
      ids.push(saved.id)
    }
  })
  return ids
}

export async function undoExpenseImport(db: Database, userId: string, ids: string[]) {
  await db.transaction(async (tx) => {
    for (const id of ids) {
      const [expense] = await tx.query<{ id: string }>(
        `SELECT e.id FROM expenses e JOIN panels p ON p.id = e.panel_id
         JOIN routes r ON r.id = p.route_id
         WHERE r.user_id = ? AND e.id = ? AND e.deleted_at IS NULL`,
        [userId, id],
      )
      if (!expense) continue
      await softDeleteExpense(tx, id)
      await removeReceiptsWithExpenses(tx, userId, [id])
      await logSyncEntry(tx, userId, 'expenses', id, 'delete', { id })
    }
  })
}
