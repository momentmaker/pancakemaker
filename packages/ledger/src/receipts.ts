import type { ReceiptContentType } from '@pancakemaker/shared'
import { EXPENSE_KEY_SQL, expenseOccurrenceKey, type ExpenseOccurrence } from './expense-key.js'
import type { Database } from './interface.js'
import { logSyncEntry } from './queries.js'

export type ScanStatus = 'none' | 'done' | 'failed'

export interface ReceiptRow {
  id: string
  expense_key: string | null
  content_type: ReceiptContentType
  byte_size: number
  vendor: string | null
  receipt_date: string | null
  total: number | null
  currency: string | null
  sales_tax: number | null
  description: string | null
  category_hint: string | null
  unclear: string
  scan_status: ScanStatus
  created_at: string
  updated_at: string
  deleted_at: string | null
}

export type ReceiptChange = Partial<
  Omit<ReceiptRow, 'id' | 'content_type' | 'byte_size' | 'created_at' | 'updated_at'>
>

export interface NewReceipt {
  id: string
  expenseKey: string | null
  contentType: ReceiptContentType
  byteSize: number
  // When the person added the file, which can be long before it uploads.
  addedAt?: string
  details?: Pick<ReceiptChange, 'vendor' | 'receipt_date' | 'total' | 'currency' | 'scan_status'>
}

export async function getReceipt(db: Database, id: string): Promise<ReceiptRow | null> {
  const [row] = await db.query<ReceiptRow>('SELECT * FROM receipts WHERE id = ?', [id])
  return row ?? null
}

export async function getExpenseReceipts(db: Database, expenseKey: string): Promise<ReceiptRow[]> {
  return db.query<ReceiptRow>(
    'SELECT * FROM receipts WHERE expense_key = ? AND deleted_at IS NULL ORDER BY created_at, id',
    [expenseKey],
  )
}

export async function getUnlinkedReceipts(db: Database): Promise<ReceiptRow[]> {
  return db.query<ReceiptRow>(
    'SELECT * FROM receipts WHERE expense_key IS NULL AND deleted_at IS NULL ORDER BY created_at DESC, id',
  )
}

async function hasLiveExpense(db: Database, userId: string, key: string): Promise<boolean> {
  const rows = await db.query<{ id: string }>(
    `SELECT e.id FROM expenses e JOIN panels p ON p.id = e.panel_id JOIN routes r ON r.id = p.route_id
     WHERE r.user_id = ? AND e.deleted_at IS NULL AND ${EXPENSE_KEY_SQL} = ? LIMIT 1`,
    [userId, key],
  )
  return rows.length > 0
}

export async function createReceipt(
  db: Database,
  userId: string,
  input: NewReceipt,
): Promise<boolean> {
  let created = false
  await db.transaction(async (tx) => {
    if (await getReceipt(tx, input.id)) return
    const linked = input.expenseKey !== null && (await hasLiveExpense(tx, userId, input.expenseKey))
    const now = new Date().toISOString()
    const { details } = input
    await tx.execute(
      `INSERT INTO receipts (
         id, expense_key, content_type, byte_size, vendor, receipt_date, total, currency,
         scan_status, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        input.id,
        linked ? input.expenseKey : null,
        input.contentType,
        input.byteSize,
        details?.vendor ?? null,
        details?.receipt_date ?? null,
        details?.total ?? null,
        details?.currency ?? null,
        details?.scan_status ?? 'none',
        input.addedAt ?? now,
        now,
      ],
    )
    const row = (await getReceipt(tx, input.id))!
    await logSyncEntry(tx, userId, 'receipts', row.id, 'create', { ...row })
    created = true
  })
  return created
}

export async function changeReceipt(
  db: Database,
  userId: string,
  id: string,
  change: ReceiptChange,
): Promise<void> {
  const changed = { ...change, updated_at: new Date().toISOString() }
  const columns = Object.keys(changed)
  await db.transaction(async (tx) => {
    await tx.execute(
      `UPDATE receipts SET ${columns.map((column) => `${column} = ?`).join(', ')} WHERE id = ?`,
      [...Object.values(changed), id],
    )
    await logSyncEntry(tx, userId, 'receipts', id, 'update', { id, ...changed })
  })
}

async function removeFor(
  db: Database,
  userId: string,
  expense: ExpenseOccurrence,
  deletedAt: string,
): Promise<void> {
  for (const receipt of await getExpenseReceipts(db, expenseOccurrenceKey(expense))) {
    await changeReceipt(db, userId, receipt.id, { deleted_at: deletedAt })
  }
}

// Receipts take the expense's own deleted_at, so Undo restores exactly the ones
// that were removed with it.
export async function removeReceiptsWithExpenses(
  db: Database,
  userId: string,
  expenseIds: string[],
): Promise<void> {
  for (const id of expenseIds) {
    const [expense] = await db.query<ExpenseOccurrence & { deleted_at: string | null }>(
      'SELECT id, source_expense_id, date, deleted_at FROM expenses WHERE id = ?',
      [id],
    )
    if (expense?.deleted_at) await removeFor(db, userId, expense, expense.deleted_at)
  }
}

export async function restoreReceiptsWithExpenses(
  db: Database,
  userId: string,
  expenseIds: string[],
  deletedAt: string | null,
): Promise<void> {
  if (!deletedAt) return
  for (const id of expenseIds) {
    const [expense] = await db.query<ExpenseOccurrence>(
      'SELECT id, source_expense_id, date FROM expenses WHERE id = ?',
      [id],
    )
    if (!expense) continue
    const receipts = await db.query<{ id: string }>(
      'SELECT id FROM receipts WHERE expense_key = ? AND deleted_at = ?',
      [expenseOccurrenceKey(expense), deletedAt],
    )
    for (const receipt of receipts) {
      await changeReceipt(db, userId, receipt.id, { deleted_at: null })
    }
  }
}

export async function unlinkReceiptsFromExpenses(
  db: Database,
  userId: string,
  expenses: ExpenseOccurrence[],
): Promise<void> {
  for (const expense of expenses) {
    for (const receipt of await getExpenseReceipts(db, expenseOccurrenceKey(expense))) {
      await changeReceipt(db, userId, receipt.id, { expense_key: null })
    }
  }
}

export async function removeReceiptsIn(
  db: Database,
  userId: string,
  column: 'category_id' | 'panel_id',
  id: string,
): Promise<void> {
  const expenses = await db.query<ExpenseOccurrence>(
    `SELECT id, source_expense_id, date FROM expenses WHERE ${column} = ?`,
    [id],
  )
  const now = new Date().toISOString()
  for (const expense of expenses) await removeFor(db, userId, expense, now)
}
