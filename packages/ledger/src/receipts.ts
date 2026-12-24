import type { ReceiptContentType } from '@pancakemaker/shared'
import { EXPENSE_KEY_SQL, expenseOccurrenceKey, type ExpenseOccurrence } from './expense-key.js'
import type { Database } from './interface.js'
import { logSyncEntry } from './queries.js'
import { DAY_OF_SERIES } from './series-rules.js'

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
  details?: Pick<
    ReceiptChange,
    'vendor' | 'receipt_date' | 'total' | 'currency' | 'description' | 'scan_status'
  >
}

/** Every new receipt starts as this row, on a device and on the server. */
export function newReceiptRow(input: NewReceipt, now: string): ReceiptRow {
  const { details } = input
  return {
    id: input.id,
    expense_key: input.expenseKey,
    content_type: input.contentType,
    byte_size: input.byteSize,
    vendor: details?.vendor ?? null,
    receipt_date: details?.receipt_date ?? null,
    total: details?.total ?? null,
    currency: details?.currency ?? null,
    sales_tax: null,
    description: details?.description ?? null,
    category_hint: null,
    unclear: '[]',
    scan_status: details?.scan_status ?? 'none',
    created_at: input.addedAt ?? now,
    updated_at: now,
    deleted_at: null,
  }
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

const SERIES_IN_KEY = 'substr(r.expense_key, 1, length(r.expense_key) - 11)'
const DATE_IN_KEY = 'substr(r.expense_key, -10)'
const MONTH_IN_KEY = 'substr(r.expense_key, -10, 7)'

const LAST_DAY_OF_MONTH_IN_KEY = `strftime('%d', ${MONTH_IN_KEY} || '-01', '+1 month', '-1 day')`

// A charge that another device added first. This one adds it only after all that it has, and only
// if the series still repeats on that day.
const IS_CHARGE_TO_COME = `EXISTS (
  SELECT 1 FROM expenses original JOIN panels panel ON panel.id = original.panel_id
  WHERE original.id = ${SERIES_IN_KEY} AND original.deleted_at IS NULL
    AND panel.recurrence_type IS NOT NULL AND original.date < ${MONTH_IN_KEY}
    AND (original.recurrence_end_date IS NULL OR original.recurrence_end_date >= ${DATE_IN_KEY})
    AND CAST(substr(r.expense_key, -2) AS INTEGER)
      = MIN(${DAY_OF_SERIES}, CAST(${LAST_DAY_OF_MONTH_IN_KEY} AS INTEGER))
    AND NOT EXISTS (
      SELECT 1 FROM expenses charge
      WHERE charge.source_expense_id = original.id AND charge.date >= ${MONTH_IN_KEY}
    )
)`

/**
 * The live receipts `r` that wait in Receipts to review: on no expense, or on one that is gone
 * because another device deleted it before it knew of the receipt. Every device reads that from
 * its rows and sends nothing, so they agree, and the receipt is attached again if the expense
 * comes back.
 */
export const IS_IN_REVIEW_SQL = `r.deleted_at IS NULL AND (r.expense_key IS NULL OR NOT (
  EXISTS (
    SELECT 1 FROM expenses e
    WHERE e.id = r.expense_key AND e.source_expense_id IS NULL AND e.deleted_at IS NULL
  ) OR EXISTS (
    SELECT 1 FROM expenses e
    WHERE e.source_expense_id = ${SERIES_IN_KEY} AND e.date = ${DATE_IN_KEY}
      AND e.deleted_at IS NULL
  ) OR ${IS_CHARGE_TO_COME}
))`

export async function getUnlinkedReceipts(db: Database): Promise<ReceiptRow[]> {
  return db.query<ReceiptRow>(
    `SELECT r.* FROM receipts r WHERE ${IS_IN_REVIEW_SQL} ORDER BY r.created_at DESC, r.id`,
  )
}

export async function isInReview(db: Database, id: string): Promise<boolean> {
  const rows = await db.query(
    `SELECT r.id FROM receipts r WHERE r.id = ? AND ${IS_IN_REVIEW_SQL}`,
    [id],
  )
  return rows.length > 0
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
    const expenseKey = linked ? input.expenseKey : null
    const row = newReceiptRow({ ...input, expenseKey }, new Date().toISOString())
    const columns = Object.keys(row)
    await tx.execute(
      `INSERT INTO receipts (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
      Object.values(row),
    )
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

// A receipt in review stays there when the category or panel of its deleted expense goes too.
export async function removeReceiptsIn(
  db: Database,
  userId: string,
  column: 'category_id' | 'panel_id',
  id: string,
): Promise<void> {
  const expenses = await db.query<ExpenseOccurrence>(
    `SELECT id, source_expense_id, date FROM expenses
     WHERE ${column} = ? AND deleted_at IS NULL`,
    [id],
  )
  const now = new Date().toISOString()
  for (const expense of expenses) await removeFor(db, userId, expense, now)
}
