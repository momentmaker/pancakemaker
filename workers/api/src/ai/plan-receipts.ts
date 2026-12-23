import { EXPENSE_KEY_SQL, expenseOccurrenceKey } from '@pancakemaker/ledger/expense-key'
import type { Database } from '@pancakemaker/ledger/interface'
import {
  changeReceipt,
  getExpenseReceipts,
  type ReceiptChange,
} from '@pancakemaker/ledger/receipts'
import { readCurrency, readDate, readTotal, readVendor, type Problem } from './edit-input.js'
import { currentExpenses, planItems, type EditPlan, type Outcome } from './edits.js'
import { HAS_RECEIPT } from './plan-expected.js'
import { getExpense } from './reads.js'
import { readReceipt, type ReceiptSnapshot } from './snapshots.js'

export interface ReceiptLink {
  receipt_id: string
  expense_id: string
  version: string // of that expense
  from_expense_id?: string // the expense the receipt is on now, if any
  vendor?: string
  date?: string
  total?: string
  currency?: string
  extra?: boolean
}

export interface ReceiptRemoval {
  receipt_id: string
  expense_id: string
  version: string
}

const UNKNOWN_RECEIPT =
  'No receipt has this ID. It may have been removed. Use list_receipts for receipts that aren’t on an expense, and search_expenses for those of an expense'
const NO_CURRENCY = 'total needs a currency. Give currency too'
const NOT_ON_EXPENSE =
  'This receipt isn’t on an expense. The person can remove it in Pancakemaker, under Receipts to review'

const callWithoutFrom =
  'If it should still go on the new expense, call again without from_expense_id'
const NOT_THERE_NOW = {
  tray: `This receipt isn’t on that expense any more. It’s in Receipts to review now. ${callWithoutFrom}`,
  deleted: `This receipt isn’t on that expense any more. The expense it was on is deleted. ${callWithoutFrom}`,
}

const onAnother = (expenseId: string): string =>
  `This receipt is on another expense, ${expenseId}. To move it, give that ID as from_expense_id`
const removeFromAnother = (expenseId: string): string =>
  `This receipt is on another expense, ${expenseId}. To remove it, give that expense_id and its version`

type Details = Partial<Pick<ReceiptSnapshot, 'vendor' | 'date' | 'total' | 'currency'>>

function readDetails(input: ReceiptLink, problems: Problem[]): Details {
  const details: Details = {}
  if (input.vendor !== undefined) details.vendor = readVendor(input.vendor, problems)
  if (input.date !== undefined) details.date = readDate(input.date, problems)
  if (input.total !== undefined) details.total = readTotal(input.total, problems)
  if (input.currency !== undefined) {
    details.currency = readCurrency(input.currency, problems) ?? null
  }
  return details
}

// Like the app's form, which takes a detail for clear once the person confirms it.
function detailsChange(details: Details, stored: ReceiptSnapshot): ReceiptChange {
  if (Object.keys(details).length === 0) return {}
  const { date, ...rest } = details
  return {
    ...rest,
    ...(date === undefined ? {} : { receipt_date: date }),
    unclear: JSON.stringify(stored.unclear.filter((field) => !(field in details))),
    scan_status: 'done',
  }
}

async function findReceipt(
  tx: Database,
  id: string,
  problems: Problem[],
): Promise<ReceiptSnapshot | null> {
  const receipt = await readReceipt(tx, id)
  if (!receipt) problems.push({ message: UNKNOWN_RECEIPT })
  return receipt
}

async function placeProblem(
  tx: Database,
  { expense_id, expense_key }: ReceiptSnapshot,
  from: string | undefined,
): Promise<string | null> {
  if (expense_id !== null) return expense_id === from ? null : onAnother(expense_id)
  if (from === undefined) return null
  if (expense_key === null) return NOT_THERE_NOW.tray
  const [deleted] = await tx.query<{ key: string }>(
    `SELECT ${EXPENSE_KEY_SQL} AS key FROM expenses e WHERE e.id = ?`,
    [from],
  )
  return deleted?.key === expense_key || from === expense_key ? null : NOT_THERE_NOW.deleted
}

async function changedReceipt(
  tx: Database,
  { receipt_id: id, expense_id }: ReceiptRemoval,
  before: ReceiptSnapshot,
): Promise<Outcome> {
  const after = await readReceipt(tx, id)
  const expense = await getExpense(tx, expense_id)
  return { change: { table: 'receipts', id, before, after }, version: expense?.version ?? null }
}

export function planLink(tx: Database, userId: string, input: ReceiptLink): Promise<EditPlan> {
  return planItems([input], async (item, problems) => {
    const { receipt_id, expense_id, version, from_expense_id, extra } = item
    const details = readDetails(item, problems)
    const stored = await findReceipt(tx, receipt_id, problems)
    const expense = await currentExpenses(tx, userId)({ id: expense_id, version }, problems)
    if (stored?.currency === null && item.total !== undefined && item.currency === undefined) {
      problems.push({ message: NO_CURRENCY })
    }
    if (!stored || !expense) return null

    const key = expenseOccurrenceKey(expense)
    const isThere = stored.expense_key === key
    if (!isThere) {
      const problem = await placeProblem(tx, stored, from_expense_id)
      if (problem) problems.push({ message: problem })
      const others = await getExpenseReceipts(tx, key)
      if (others.length > 0 && !extra) problems.push({ message: HAS_RECEIPT })
    }
    if (problems.length > 0) return null
    const isNew = Object.entries(details).some(
      ([field, value]) => stored[field as keyof Details] !== value,
    )
    if (isThere && !isNew) return { skipped: 'no_change', id: receipt_id }

    await changeReceipt(tx, userId, receipt_id, {
      ...detailsChange(details, stored),
      expense_key: key,
    })
    return changedReceipt(tx, item, stored)
  })
}

export function planRemoval(
  tx: Database,
  userId: string,
  input: ReceiptRemoval,
): Promise<EditPlan> {
  return planItems([input], async (item, problems) => {
    const { receipt_id, expense_id, version } = item
    const stored = await findReceipt(tx, receipt_id, problems)
    const expense = await currentExpenses(tx, userId)({ id: expense_id, version }, problems)
    if (stored && expense && stored.expense_id !== expense.id) {
      const { expense_id: current } = stored
      problems.push({ message: current === null ? NOT_ON_EXPENSE : removeFromAnother(current) })
    }
    if (!stored || problems.length > 0) return null

    await changeReceipt(tx, userId, receipt_id, { deleted_at: new Date().toISOString() })
    return changedReceipt(tx, item, stored)
  })
}
