import type { Database } from '@pancakemaker/ledger/interface'
import type { ExportRange } from '@pancakemaker/ledger/queries'
import { getReceipt } from '@pancakemaker/ledger/receipts'
import { getTaxExpenses, type TaxExpense } from '@pancakemaker/ledger/tax-expenses'
import { waitingReceipts, type WaitingReceipt } from '../../sync/waiting-receipts'

async function withoutRow(db: Database, files: WaitingReceipt[]): Promise<WaitingReceipt[]> {
  const rows = await Promise.all(files.map(({ id }) => getReceipt(db, id)))
  return files.filter((_file, index) => rows[index] === null)
}

export interface PackExpenses {
  expenses: TaxExpense[]
  waiting: WaitingReceipt[]
}

/**
 * What goes into a Tax Pack, with the receipts that this device hasn't uploaded yet. It reads those
 * first. One that finishes uploading in between is then seen both here and on its expense, and never
 * in neither place.
 */
export async function readPackExpenses(
  db: Database,
  userId: string,
  range: ExportRange,
): Promise<PackExpenses> {
  const waiting = await waitingReceipts.list(userId)
  const notStored = await withoutRow(db, waiting)
  const stored = await getTaxExpenses(db, userId, range)
  const expenses = stored.map((expense) => {
    const added = notStored
      .filter(({ id, expenseKey }) => {
        const isListed = expense.receipts.some((receipt) => receipt.id === id)
        return expenseKey === expense.key && !isListed
      })
      .map(({ id, contentType, bytes }) => ({
        id,
        content_type: contentType,
        byte_size: bytes.byteLength,
        vendor: null,
      }))
    return { ...expense, receipts: [...expense.receipts, ...added] }
  })
  return { expenses, waiting }
}
