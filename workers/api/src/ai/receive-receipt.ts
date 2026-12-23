import type { ReceiptContentType } from '@pancakemaker/shared'
import { EXPENSE_KEY_SQL } from '@pancakemaker/ledger/expense-key'
import type { Database } from '@pancakemaker/ledger/interface'
import { createReceipt } from '@pancakemaker/ledger/receipts'
import type { FileRefusal } from '../lib/receipt-store.js'
import type { BatchView } from './batches.js'
import type { ExpectedReceipt } from './expected-receipts.js'
import { getExpense, LIVE_EXPENSES, toDecimal } from './reads.js'
import { readReceipt, type Change } from './snapshots.js'

export interface ReceivedFile {
  bytes: ArrayBuffer
  contentType: ReceiptContentType
}

export interface ReceivedReceipt {
  status: 'attached' | 'in_tray'
  receipt_id: string
  expense: { id: string; version: string } | null
}

export type ReceiveRefusal =
  | { status: 'refused'; code: 'not_expected' | 'already_received' }
  | { status: 'refused'; file: FileRefusal }

interface WaitingExpense {
  id: string
  date: string
  amount: string
  currency: string
  description: string | null
  category: string
  receipts: number
}

export interface WaitingReceipts {
  batch: BatchView
  waiting: {
    id: string
    file_name: string
    extra: boolean
    vendor: string | null
    date: string | null
    total: string | null
    currency: string | null
    // Null when it was deleted. The file then goes to the tray.
    expense: WaitingExpense | null
  }[]
}

/** Null when a receipt with this ID exists already, so that its file is never replaced. */
export async function planReceived(
  tx: Database,
  userId: string,
  expected: ExpectedReceipt,
  { bytes, contentType }: ReceivedFile,
): Promise<{ change: Change; received: ReceivedReceipt } | null> {
  const { id, expense_key: expenseKey, vendor, receipt_date, total, currency } = expected
  const isRead = [vendor, receipt_date, total].some((detail) => detail !== null)
  const scan_status = isRead ? 'done' : 'none'
  const isCreated = await createReceipt(tx, userId, {
    id,
    expenseKey,
    contentType,
    byteSize: bytes.byteLength,
    details: { vendor, receipt_date, total, currency, scan_status },
  })
  if (!isCreated) return null

  const after = await readReceipt(tx, id)
  const expense = after?.expense_id ? await getExpense(tx, after.expense_id) : null
  return {
    change: { table: 'receipts', id, before: null, after },
    received: {
      status: expense ? 'attached' : 'in_tray',
      receipt_id: id,
      expense: expense && { id: expense.id, version: expense.version },
    },
  }
}

async function liveExpenses(db: Database, keys: string[]): Promise<Map<string, WaitingExpense>> {
  const rows = await db.query<Omit<WaitingExpense, 'amount'> & { key: string; amount: number }>(
    `SELECT ${EXPENSE_KEY_SQL} AS key, e.id, e.date, e.amount, e.currency, e.description,
            c.name AS category,
            (SELECT COUNT(*) FROM receipts rc
             WHERE rc.expense_key = ${EXPENSE_KEY_SQL} AND rc.deleted_at IS NULL) AS receipts
     ${LIVE_EXPENSES}
     WHERE e.deleted_at IS NULL AND ${EXPENSE_KEY_SQL} IN (SELECT value FROM json_each(?))`,
    [JSON.stringify(keys)],
  )
  return new Map(
    rows.map(({ key, amount, ...values }) => [key, { ...values, amount: toDecimal(amount) }]),
  )
}

const LAST = '9999-12-31'

/** With the expense of each as it is now, the oldest first and deleted ones last. */
export async function describeWaiting(
  db: Database,
  rows: ExpectedReceipt[],
): Promise<WaitingReceipts['waiting']> {
  const expenses = await liveExpenses(
    db,
    rows.map((row) => row.expense_key),
  )
  return rows
    .map(({ id, file_name, is_extra, vendor, receipt_date, total, currency, expense_key }) => ({
      id,
      file_name,
      extra: is_extra === 1,
      vendor,
      date: receipt_date,
      total: total === null ? null : toDecimal(total),
      currency,
      expense: expenses.get(expense_key) ?? null,
    }))
    .sort((a, b) => (a.expense?.date ?? LAST).localeCompare(b.expense?.date ?? LAST))
}
