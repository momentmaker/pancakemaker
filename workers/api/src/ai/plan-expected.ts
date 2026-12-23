import { EXPENSE_KEY_SQL } from '@pancakemaker/ledger/expense-key'
import type { Database } from '@pancakemaker/ledger/interface'
import { getExpenseReceipts } from '@pancakemaker/ledger/receipts'
import {
  readCurrency,
  readDate,
  readExternalId,
  readFileName,
  readTotal,
  readVendor,
  type Problem,
} from './edit-input.js'
import { externalExpenseIds, ifGiven, UNKNOWN_EXPENSE } from './edits.js'
import { InvalidEditError } from './errors.js'
import type { ExpectedReceipt } from './expected-receipts.js'
import { LIVE_EXPENSES } from './reads.js'

export const MAX_EXPECTED = 50

export interface ReceiptToExpect {
  expense_id?: string
  external_id?: string // of an expense that was added with it. Exactly one of the two
  file_name: string
  vendor?: string
  date?: string
  total?: string
  currency?: string // needed with total
  extra?: boolean
}

export interface ExpectResult {
  status: 'saved' | 'preview' | 'nothing_saved'
  batch: string | null
  // In a preview, the ID of a new one is null, because it isn't final.
  receipts: {
    item: number
    id: string | null
    expense_id: string
    file_name: string
    replaces?: string // the file that the expense waited for until now
  }[]
  skipped: { item: number; id: string; reason: 'already_received' }[]
  problems: { item: number; message: string }[]
}

interface PlannedReceipt {
  item: number
  expenseId: string
  row: ExpectedReceipt // still with the batch it was in, or the one it replaces, if any
  replaces?: ExpectedReceipt
}

export interface ExpectPlan extends Pick<ExpectResult, 'skipped' | 'problems'> {
  receipts: PlannedReceipt[]
}

const ONE_ID = 'Give either expense_id or external_id'
const UNKNOWN_EXTERNAL_ID =
  'No expense was added with this external_id, or it was deleted. Use expense_id for other expenses'
const NO_CURRENCY = 'total needs a currency'
const REPEATED_FILE =
  'This expense and file_name are in the call more than once. Give each file once. If two ' +
  'different files have the same name, give one of them another name, such as image-2.jpg, and extra'
const REPEATED_EXPENSE =
  'This expense is in the call more than once. Set extra on all of its items but one'
export const HAS_RECEIPT = 'This expense already has a receipt. Set extra if this is another one'

interface FoundExpense {
  id: string
  key: string
  receipts: ReadonlySet<string>
}

type Details = Pick<ExpectedReceipt, 'vendor' | 'receipt_date' | 'total' | 'currency'>

interface Request {
  item: number
  expense: FoundExpense
  fileName: string
  isExtra: boolean
  details: Details
}

async function readExpenseId(
  userId: string,
  { expense_id, external_id }: ReceiptToExpect,
  problems: Problem[],
): Promise<string | undefined> {
  if ((expense_id === undefined) === (external_id === undefined)) {
    problems.push({ message: ONE_ID })
    return undefined
  }
  if (external_id === undefined) return expense_id
  if (readExternalId(external_id, problems) === undefined) return undefined
  const [id] = await externalExpenseIds(userId, [{ external_id }])
  return id
}

async function findExpense(
  db: Database,
  userId: string,
  input: ReceiptToExpect,
  problems: Problem[],
): Promise<FoundExpense | undefined> {
  const id = await readExpenseId(userId, input, problems)
  if (id === undefined) return undefined
  const [found] = await db.query<{ id: string; key: string }>(
    `SELECT e.id, ${EXPENSE_KEY_SQL} AS key ${LIVE_EXPENSES}
     WHERE e.id = ? AND e.deleted_at IS NULL`,
    [id],
  )
  if (!found) {
    problems.push({
      message: input.external_id === undefined ? UNKNOWN_EXPENSE : UNKNOWN_EXTERNAL_ID,
    })
    return undefined
  }
  const receipts = await getExpenseReceipts(db, found.key)
  return { ...found, receipts: new Set(receipts.map((receipt) => receipt.id)) }
}

function readDetails(input: ReceiptToExpect, problems: Problem[]): Details {
  const details = {
    vendor: ifGiven(input.vendor, (value) => readVendor(value, problems)) ?? null,
    receipt_date: ifGiven(input.date, (value) => readDate(value, problems)) ?? null,
    total: ifGiven(input.total, (value) => readTotal(value, problems)) ?? null,
    currency: ifGiven(input.currency, (value) => readCurrency(value, problems)) ?? null,
  }
  if (input.total !== undefined && input.currency === undefined) {
    problems.push({ message: NO_CURRENCY })
  }
  return details
}

// A Mac can write the é of a file name as two characters.
const comparedName = (name: string): string => name.normalize('NFC').toLowerCase()

const isSameName = (a: string, b: string): boolean => comparedName(a) === comparedName(b)

function repeats({ expense, fileName, isExtra }: Request, earlier: Request[]): string | undefined {
  const forExpense = earlier.filter((other) => other.expense.key === expense.key)
  if (forExpense.some((other) => isSameName(other.fileName, fileName))) return REPEATED_FILE
  if (!isExtra && forExpense.some((other) => !other.isExtra)) return REPEATED_EXPENSE
  return undefined
}

// Every item is checked, also after one has a problem, so that one answer lists them all.
async function readRequests(
  db: Database,
  userId: string,
  items: ReceiptToExpect[],
): Promise<{ requests: Request[]; problems: ExpectResult['problems'] }> {
  const requests: Request[] = []
  const problems: ExpectResult['problems'] = []
  for (const [item, input] of items.entries()) {
    const found: Problem[] = []
    const expense = await findExpense(db, userId, input, found)
    const fileName = readFileName(input.file_name, found)
    const details = readDetails(input, found)
    if (expense && fileName !== undefined) {
      const request = { item, expense, fileName, isExtra: input.extra === true, details }
      const repeated = repeats(request, requests)
      if (repeated) found.push({ message: repeated })
      requests.push(request)
    }
    problems.push(...found.map(({ message }) => ({ item, message })))
  }
  return { requests, problems }
}

type Match =
  | { received: string }
  | { problem: string }
  | { waiting: ExpectedReceipt }
  | { replaces: ExpectedReceipt | undefined } // without one, the file is just a new one

function matchRow({ expense, fileName, isExtra }: Request, rows: ExpectedReceipt[]): Match {
  const forExpense = rows.filter((row) => row.expense_key === expense.key)
  const attached = forExpense.filter(
    (row) => row.received_at !== null && expense.receipts.has(row.id),
  )
  const received = attached.find((row) => isSameName(row.file_name, fileName))
  if (received) return { received: received.id }

  const waiting = forExpense.filter((row) => row.received_at === null)
  const sameFile = waiting.find((row) => isSameName(row.file_name, fileName))
  // An extra file can arrive before the main one, which then still waits.
  const stillWaits = sameFile !== undefined && attached.length === expense.receipts.size
  if (!isExtra && expense.receipts.size > 0 && !stillWaits) return { problem: HAS_RECEIPT }
  if (sameFile) return { waiting: sameFile }
  return { replaces: isExtra ? undefined : waiting.find((row) => row.is_extra === 0) }
}

/**
 * Works out which rows to save. An expense waits for one file, and for more only when those are
 * extra: another file replaces the one it waits for. It gets a row of its own, so that a link of
 * the earlier file can't save that one with the new details.
 */
export async function planExpected(
  db: Database,
  userId: string,
  items: ReceiptToExpect[],
  findRows: (expenseKeys: string[]) => Promise<ExpectedReceipt[]>,
): Promise<ExpectPlan> {
  if (items.length < 1 || items.length > MAX_EXPECTED) {
    throw new InvalidEditError(`A call takes 1 to ${MAX_EXPECTED} items`)
  }
  const { requests, problems } = await readRequests(db, userId, items)
  let rows = await findRows([...new Set(requests.map(({ expense }) => expense.key))])
  const plan: ExpectPlan = { receipts: [], skipped: [], problems }
  for (const request of requests) {
    const { item, expense, fileName, isExtra, details } = request
    const match = matchRow(request, rows)
    if ('received' in match) {
      plan.skipped.push({ item, id: match.received, reason: 'already_received' })
    } else if ('problem' in match) {
      problems.push({ item, message: match.problem })
    } else {
      const waiting = 'waiting' in match ? match.waiting : undefined
      const replaces = 'replaces' in match ? match.replaces : undefined
      const row: ExpectedReceipt = {
        id: waiting?.id ?? crypto.randomUUID(),
        batch_id: (waiting ?? replaces)?.batch_id ?? null,
        expense_key: expense.key,
        file_name: fileName,
        ...details,
        // An extra one stays one, so that an expense never waits for two that aren't.
        is_extra: isExtra || waiting?.is_extra === 1 ? 1 : 0,
        received_at: null,
      }
      // A later item of the call has to see what this one asked for.
      rows = [...rows.filter(({ id }) => id !== row.id && id !== replaces?.id), row]
      plan.receipts.push({ item, expenseId: expense.id, row, replaces })
    }
  }
  problems.sort((a, b) => a.item - b.item)
  return plan
}

export function expectResult(
  { receipts, skipped, problems }: ExpectPlan,
  status: ExpectResult['status'],
  batch: string | null,
): ExpectResult {
  const shown = status === 'nothing_saved' ? [] : receipts
  return {
    status,
    batch,
    receipts: shown.map(({ item, expenseId, row, replaces }) => ({
      item,
      id: status === 'preview' && (replaces || row.batch_id === null) ? null : row.id,
      expense_id: expenseId,
      file_name: row.file_name,
      ...(replaces && { replaces: replaces.file_name }),
    })),
    skipped,
    problems,
  }
}
