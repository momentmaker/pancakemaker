import { logExpenseChange } from '@pancakemaker/ledger/expense-log'
import type { Database } from '@pancakemaker/ledger/interface'
import { setExpenseTags } from '@pancakemaker/ledger/lenses'
import { updateExpense } from '@pancakemaker/ledger/queries'

export interface ExpenseValues {
  date: string
  amount: number // cents
  currency: string
  description: string | null
  categoryId: string
  panelId: string
  tags: string[]
}

/**
 * Gives an expense these values and tags without the app's checks of an edit, and logs the whole
 * row, because the devices may have other values for any part of it.
 */
export async function overwriteExpense(
  tx: Database,
  userId: string,
  id: string,
  { tags, ...values }: ExpenseValues,
): Promise<void> {
  const saved = await updateExpense(tx, id, values)
  await setExpenseTags(tx, userId, id, tags)
  await logExpenseChange(tx, userId, saved!)
}
