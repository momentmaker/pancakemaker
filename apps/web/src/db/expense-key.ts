export interface ExpenseOccurrence {
  id: string
  source_expense_id: string | null
  date: string
}

// Devices generate recurring charges themselves, so the same charge can have a
// different ID on each one. Series and date identify it everywhere.
export function expenseOccurrenceKey(expense: ExpenseOccurrence): string {
  return expense.source_expense_id ? `${expense.source_expense_id}:${expense.date}` : expense.id
}

export const EXPENSE_KEY_SQL = `CASE WHEN e.source_expense_id IS NULL THEN e.id
  ELSE e.source_expense_id || ':' || e.date END`
