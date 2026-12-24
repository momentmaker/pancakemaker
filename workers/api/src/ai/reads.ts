import type { ReceiptContentType } from '@pancakemaker/shared'
import { derivedId } from '@pancakemaker/ledger/derived-id'
import { EXPENSE_KEY_SQL } from '@pancakemaker/ledger/expense-key'
import { isImportDate } from '@pancakemaker/ledger/import-values'
import type { Database } from '@pancakemaker/ledger/interface'
import { getTagsForExpenses } from '@pancakemaker/ledger/lenses'
import { getReceipt, IS_IN_REVIEW_SQL, type ReceiptRow } from '@pancakemaker/ledger/receipts'
import { InvalidFilterError, NothingSyncedError } from './errors.js'
import { AMOUNT_FORMAT, parsePlainAmount } from './plain-amount.js'

export const DEFAULT_LIMIT = 50
// The tags and receipts of a page of expenses are looked up with one bound value per expense.
export const MAX_LIMIT = 100
// A Durable Object query takes at most 100 values, and a word can need five.
export const MAX_WORDS = 16

type RouteType = 'personal' | 'business'
type Recurrence = 'monthly' | 'annual'

export interface ExpenseFilter {
  from?: string
  to?: string
  text?: string
  min_amount?: string
  max_amount?: string
  currency?: string
  category_id?: string
  panel_id?: string
  route?: RouteType
  tag?: string
  has_receipt?: boolean
  cursor?: string
  limit?: number
}

export interface ExpenseView {
  id: string
  date: string
  amount: string
  currency: string
  description: string | null
  category: string
  category_id: string
  panel: string
  panel_id: string
  route: RouteType
  tags: string[]
  recurring: boolean
  receipts: string[]
  version: string
}

export interface SimilarExpense extends ExpenseView {
  deleted?: true
}

export interface ExpensePage {
  expenses: ExpenseView[]
  next_cursor: string | null
}

export type TotalsGroup = 'month' | 'category' | 'panel' | 'tag' | 'route'

export interface TotalsQuery {
  from?: string
  to?: string
  route?: RouteType
  group_by: TotalsGroup
}

export interface TotalsRow {
  key: string
  id: string | null
  route: RouteType | null
  currency: string
  total: string
  count: number
}

export interface Totals {
  groups: TotalsRow[]
  overlapping: boolean
}

export interface OverviewRoute {
  id: string
  type: RouteType
  categories: { id: string; name: string }[]
  panels: {
    id: string
    name: string
    currency: string
    is_default: boolean
    archived: boolean
    recurring: Recurrence | null
  }[]
}

export interface Overview {
  latest_change: string | null
  routes: OverviewRoute[]
  tags: string[]
  currencies: string[]
  expense_count: number
  first_expense_date: string | null
  last_expense_date: string | null
}

export interface ReceiptView {
  id: string
  content_type: ReceiptContentType
  added: string
  vendor: string | null
  date: string | null
  total: string | null
  currency: string | null
  sales_tax: string | null
  description: string | null
  category_hint: string | null
  // Fields the scan wasn't sure of.
  unclear: string[]
}

export interface TrayQuery {
  cursor?: string
  limit?: number
}

export interface TrayPage {
  receipts: ReceiptView[]
  next_cursor: string | null
}

export interface ReceiptDetails extends ReceiptView {
  expense_id: string | null
}

// The rows the app's export counts.
export const LIVE_EXPENSES = `FROM expenses e
  JOIN panels p ON p.id = e.panel_id
  JOIN categories c ON c.id = e.category_id
  JOIN routes r ON r.id = p.route_id`

type Condition = [value: unknown, sql: string, params?: unknown[]]

function liveWhere(conditions: Condition[]): { sql: string; values: unknown[] } {
  const used = conditions.filter(([value]) => value !== undefined)
  return {
    sql: ['e.deleted_at IS NULL', ...used.map(([, sql]) => sql)].join(' AND '),
    values: used.flatMap(([value, , params]) => params ?? [value]),
  }
}

function given<T extends string>(value: T | undefined): T | undefined {
  return value === '' ? undefined : value
}

function dateValue(field: string, value: string | undefined): string | undefined {
  const date = given(value)
  if (date !== undefined && !isImportDate(date)) {
    throw new InvalidFilterError(`${field} must be a date like 2026-01-31`)
  }
  return date
}

function dateRange(
  from: string | undefined,
  to: string | undefined,
): [string | undefined, string | undefined] {
  const start = dateValue('from', from)
  const end = dateValue('to', to)
  if (start !== undefined && end !== undefined && start > end) {
    throw new InvalidFilterError('from must not be later than to')
  }
  return [start, end]
}

function amountValue(field: string, value: string | undefined): number | undefined {
  const text = given(value)
  if (text === undefined) return undefined
  const cents = parsePlainAmount(text)
  if (cents === null) throw new InvalidFilterError(`${field} must be an amount ${AMOUNT_FORMAT}`)
  return cents
}

function amountRange(
  min: string | undefined,
  max: string | undefined,
): [number | undefined, number | undefined] {
  const low = amountValue('min_amount', min)
  const high = amountValue('max_amount', max)
  if (low !== undefined && high !== undefined && low > high) {
    throw new InvalidFilterError('min_amount must not be more than max_amount')
  }
  return [low, high]
}

function routeValue(value: RouteType | undefined): RouteType | undefined {
  const route = given(value)
  if (route !== undefined && route !== 'personal' && route !== 'business') {
    throw new InvalidFilterError('route must be personal or business')
  }
  return route
}

export function limitValue(limit: number = DEFAULT_LIMIT): number {
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    throw new InvalidFilterError(`limit must be a whole number from 1 to ${MAX_LIMIT}`)
  }
  return limit
}

const EXPENSE_CURSOR = /^(\d{4}-\d{2}-\d{2})\|(.+)$/
export const TIME_CURSOR = /^(\d{4}-\d{2}-\d{2}[^|]*)\|(.+)$/

export function cursorValue(value: string | undefined, shape: RegExp): string[] | undefined {
  const cursor = given(value)
  if (cursor === undefined) return undefined
  const match = shape.exec(cursor)
  if (!match) throw new InvalidFilterError('cursor must be a next_cursor from an earlier page')
  return match.slice(1)
}

export function toDecimal(hundredths: number): string {
  const digits = String(Math.abs(hundredths)).padStart(3, '0')
  return `${hundredths < 0 ? '-' : ''}${digits.slice(0, -2)}.${digits.slice(-2)}`
}

function placeholders(values: unknown[]): string {
  return values.map(() => '?').join(', ')
}

export async function requireSynced(db: Database): Promise<void> {
  const routes = await db.query('SELECT 1 FROM routes LIMIT 1')
  if (routes.length === 0) throw new NothingSyncedError()
}

export async function getOverview(db: Database): Promise<Overview> {
  await requireSynced(db)
  const [state] = await db.query<{ value: string }>(
    "SELECT value FROM copy_state WHERE key = 'cursor'",
  )
  const routes = await db.query<{ id: string; type: RouteType }>(
    'SELECT id, type FROM routes ORDER BY type DESC, created_at, id',
  )
  const categories = await db.query<{ id: string; route_id: string; name: string }>(
    'SELECT id, route_id, name FROM categories ORDER BY sort_order, name, id',
  )
  const panels = await db.query<{
    id: string
    route_id: string
    name: string
    currency: string
    is_default: number
    is_archived: number
    recurrence_type: Recurrence | null
  }>(
    `SELECT id, route_id, name, currency, is_default, is_archived, recurrence_type
     FROM panels ORDER BY sort_order, name, id`,
  )
  const tags = await db.query<{ name: string }>(
    `SELECT DISTINCT LOWER(t.name) AS name ${LIVE_EXPENSES}
     JOIN expense_tags et ON et.expense_id = e.id JOIN tags t ON t.id = et.tag_id
     WHERE e.deleted_at IS NULL ORDER BY name`,
  )
  const currencies = await db.query<{ currency: string }>(
    `SELECT e.currency ${LIVE_EXPENSES} WHERE e.deleted_at IS NULL
     UNION SELECT currency FROM panels ORDER BY currency`,
  )
  const [expenses] = await db.query<{ n: number; first: string | null; last: string | null }>(
    `SELECT COUNT(*) AS n, MIN(e.date) AS first, MAX(e.date) AS last ${LIVE_EXPENSES}
     WHERE e.deleted_at IS NULL`,
  )

  return {
    latest_change: state ? state.value.slice(0, state.value.lastIndexOf('|')) : null,
    routes: routes.map(({ id, type }) => ({
      id,
      type,
      categories: categories
        .filter((category) => category.route_id === id)
        .map((category) => ({ id: category.id, name: category.name })),
      panels: panels
        .filter((panel) => panel.route_id === id)
        .map((panel) => ({
          id: panel.id,
          name: panel.name,
          currency: panel.currency,
          is_default: panel.is_default === 1,
          archived: panel.is_archived === 1,
          recurring: panel.recurrence_type,
        })),
    })),
    tags: tags.map((tag) => tag.name),
    currencies: currencies.map((row) => row.currency),
    expense_count: expenses.n,
    first_expense_date: expenses.first,
    last_expense_date: expenses.last,
  }
}

const asciiLower = (text: string): string =>
  text.replace(/[A-Z]/g, (letter) => letter.toLowerCase())

const toUpper = (letter: string): string => letter.toUpperCase()

// SQLite's LOWER changes only A-Z, so accented letters are looked for in each case.
function wordCondition(word: string): Condition {
  const lower = word.toLowerCase()
  const firstRaised = lower.replace(/\p{L}/u, toUpper)
  const eachPartRaised = lower.replace(/(?<![\p{L}\p{M}])\p{L}/gu, toUpper)
  const everyForm = [word, lower, word.toUpperCase(), firstRaised, eachPartRaised]
  const forms = [...new Set(everyForm.map(asciiLower))]
  const contains = forms.map(() => "INSTR(LOWER(COALESCE(e.description, '')), ?) > 0")
  return [word, `(${contains.join(' OR ')})`, forms]
}

function textConditions(text: string | undefined): Condition[] {
  const words = (text ?? '').split(/\s+/).filter((word) => word !== '')
  if (words.length > MAX_WORDS) {
    throw new InvalidFilterError(`text can have at most ${MAX_WORDS} words`)
  }
  return words.map(wordCondition)
}

type FoundExpense = Omit<ExpenseView, 'amount' | 'tags' | 'recurring' | 'receipts' | 'version'> & {
  amount: number
  updated_at: string
  deleted_at: string | null
  recurring: number
  expense_key: string
}

function searchConditions(filter: ExpenseFilter): Condition[] {
  const hasReceipt = filter.has_receipt
  const cursor = cursorValue(filter.cursor, EXPENSE_CURSOR)
  const [from, to] = dateRange(filter.from, filter.to)
  const [minAmount, maxAmount] = amountRange(filter.min_amount, filter.max_amount)
  return [
    [from, 'e.date >= ?'],
    [to, 'e.date <= ?'],
    ...textConditions(filter.text),
    [minAmount, 'e.amount >= ?'],
    [maxAmount, 'e.amount <= ?'],
    [given(filter.currency)?.toUpperCase(), 'e.currency = ?'],
    [given(filter.category_id), 'e.category_id = ?'],
    [given(filter.panel_id), 'e.panel_id = ?'],
    [routeValue(filter.route), 'r.type = ?'],
    [
      // SQLite's LOWER leaves accented capitals alone, and tags are saved in lower case.
      given(filter.tag)?.replace(/^\++/, '').toLowerCase(),
      `EXISTS (SELECT 1 FROM expense_tags et JOIN tags t ON t.id = et.tag_id
               WHERE et.expense_id = e.id AND LOWER(t.name) = LOWER(?))`,
    ],
    [
      hasReceipt,
      `${hasReceipt ? '' : 'NOT '}EXISTS (SELECT 1 FROM receipts rc
         WHERE rc.expense_key = ${EXPENSE_KEY_SQL} AND rc.deleted_at IS NULL)`,
      [],
    ],
    [cursor, '(e.date, e.id) < (?, ?)', cursor],
  ]
}

async function receiptsByKey(db: Database, keys: string[]): Promise<Map<string, string[]>> {
  const map = new Map<string, string[]>()
  if (keys.length === 0) return map
  const rows = await db.query<{ id: string; expense_key: string }>(
    `SELECT id, expense_key FROM receipts
     WHERE deleted_at IS NULL AND expense_key IN (${placeholders(keys)})
     ORDER BY created_at, id`,
    keys,
  )
  for (const row of rows) map.set(row.expense_key, [...(map.get(row.expense_key) ?? []), row.id])
  return map
}

async function findExpenses(
  db: Database,
  rest: string,
  values: unknown[],
): Promise<FoundExpense[]> {
  return db.query<FoundExpense>(
    `SELECT e.id, e.date, e.amount, e.currency, e.description,
            c.name AS category, c.id AS category_id, p.name AS panel, p.id AS panel_id,
            r.type AS route, e.updated_at, e.deleted_at, ${EXPENSE_KEY_SQL} AS expense_key,
            (e.source_expense_id IS NOT NULL OR e.is_recurring = 1
             OR e.recurrence_type IS NOT NULL OR p.recurrence_type IS NOT NULL) AS recurring
     ${LIVE_EXPENSES}
     ${rest}`,
    values,
  )
}

// updated_at stays the same when tags, receipts, or a deleted category or panel change an expense.
async function expenseVersion(
  updatedAt: string,
  view: Pick<ExpenseView, 'category_id' | 'panel_id' | 'tags' | 'receipts'>,
): Promise<string> {
  const { category_id, panel_id, tags, receipts } = view
  const covered = [updatedAt, category_id, panel_id, [...tags].sort(), [...receipts].sort()]
  return (await derivedId(JSON.stringify(covered))).slice(0, 16)
}

async function expenseViews(db: Database, rows: FoundExpense[]): Promise<ExpenseView[]> {
  const tags = await getTagsForExpenses(
    db,
    rows.map((row) => row.id),
  )
  const receipts = await receiptsByKey(
    db,
    rows.map((row) => row.expense_key),
  )
  return Promise.all(
    rows.map(async ({ expense_key, amount, recurring, updated_at, deleted_at: _, ...row }) => {
      const view = {
        ...row,
        amount: toDecimal(amount),
        tags: tags.get(row.id) ?? [],
        recurring: recurring === 1,
        receipts: receipts.get(expense_key) ?? [],
      }
      return { ...view, version: await expenseVersion(updated_at, view) }
    }),
  )
}

export async function searchExpenses(db: Database, filter: ExpenseFilter): Promise<ExpensePage> {
  await requireSynced(db)
  const limit = limitValue(filter.limit)
  const where = liveWhere(searchConditions(filter))
  const rows = await findExpenses(
    db,
    `WHERE ${where.sql} ORDER BY e.date DESC, e.id DESC LIMIT ?`,
    [...where.values, limit + 1],
  )
  const page = rows.slice(0, limit)
  const last = page.at(-1)
  return {
    expenses: await expenseViews(db, page),
    next_cursor: rows.length > limit && last ? `${last.date}|${last.id}` : null,
  }
}

export async function getExpense(db: Database, id: string): Promise<ExpenseView | null> {
  const rows = await findExpenses(db, 'WHERE e.id = ? AND e.deleted_at IS NULL', [id])
  const [expense] = await expenseViews(db, rows)
  return expense ?? null
}

const NEAR_DAYS = 5
const MAX_SIMILAR = 5

const isNear = (date: string): string =>
  `e.date BETWEEN DATE(${date}, '-${NEAR_DAYS} days') AND DATE(${date}, '+${NEAR_DAYS} days')`

interface ExpenseValues {
  date: string
  amount: number
  currency?: string
}

/**
 * Expenses with this currency and amount on a nearby date. Those that aren't deleted come first,
 * and then the closest.
 */
export async function findSimilarExpenses(
  db: Database,
  { date, amount, currency }: ExpenseValues,
  leftOut: { added: ReadonlySet<string>; undone: ReadonlySet<string> },
): Promise<SimilarExpense[]> {
  const rows = await findExpenses(
    db,
    `WHERE e.currency = ? AND e.amount = ? AND ${isNear('?')}
       AND e.id NOT IN (SELECT value FROM json_each(?))
       AND (e.deleted_at IS NULL OR e.id NOT IN (SELECT value FROM json_each(?)))
     ORDER BY e.deleted_at IS NOT NULL, ABS(JULIANDAY(e.date) - JULIANDAY(?)), e.date DESC, e.id
     LIMIT ?`,
    [
      currency,
      amount,
      date,
      date,
      JSON.stringify([...leftOut.added]),
      JSON.stringify([...leftOut.undone]),
      date,
      MAX_SIMILAR,
    ],
  )
  const views = await expenseViews(db, rows)
  return views.map((view, index) =>
    rows[index].deleted_at === null ? view : { ...view, deleted: true },
  )
}

/** The IDs of all deleted expenses that findSimilarExpenses could give for one of these. */
export async function findSimilarDeleted(
  db: Database,
  expenses: ExpenseValues[],
): Promise<string[]> {
  const rows = await db.query<{ id: string }>(
    `SELECT DISTINCT e.id
     FROM json_each(?) wanted
     CROSS JOIN expenses e ON ${isNear("json_extract(wanted.value, '$.date')")}
     WHERE e.deleted_at IS NOT NULL
       AND e.amount = json_extract(wanted.value, '$.amount')
       AND e.currency = json_extract(wanted.value, '$.currency')`,
    [JSON.stringify(expenses)],
  )
  return rows.map((row) => row.id)
}

const GROUPS: Record<TotalsGroup, { key: string; id?: string; route?: string; join?: string }> = {
  month: { key: 'SUBSTR(e.date, 1, 7)' },
  category: { key: 'c.name', id: 'c.id', route: 'r.type' },
  panel: { key: 'p.name', id: 'p.id', route: 'r.type' },
  route: { key: 'r.type', route: 'r.type' },
  tag: {
    key: 'g.name',
    join: `JOIN (SELECT DISTINCT et.expense_id, LOWER(t.name) AS name
                 FROM expense_tags et JOIN tags t ON t.id = et.tag_id) g ON g.expense_id = e.id`,
  },
}

export async function getTotals(db: Database, query: TotalsQuery): Promise<Totals> {
  await requireSynced(db)
  if (!Object.hasOwn(GROUPS, query.group_by)) {
    throw new InvalidFilterError(`group_by must be one of ${Object.keys(GROUPS).join(', ')}`)
  }
  const group = GROUPS[query.group_by]
  const [from, to] = dateRange(query.from, query.to)
  const where = liveWhere([
    [from, 'e.date >= ?'],
    [to, 'e.date <= ?'],
    [routeValue(query.route), 'r.type = ?'],
  ])
  const rows = await db.query<Omit<TotalsRow, 'total'> & { total: number }>(
    `SELECT ${group.key} AS key, ${group.id ?? 'NULL'} AS id, ${group.route ?? 'NULL'} AS route,
            e.currency AS currency, SUM(e.amount) AS total, COUNT(*) AS count
     ${LIVE_EXPENSES}
     ${group.join ?? ''}
     WHERE ${where.sql}
     GROUP BY 1, 2, 3, 4
     ORDER BY 1, 4, 3, 2`,
    where.values,
  )
  return {
    groups: rows.map((row) => ({ ...row, total: toDecimal(row.total) })),
    overlapping: query.group_by === 'tag',
  }
}

export function unclearFields(stored: string): string[] {
  let fields: unknown
  try {
    fields = JSON.parse(stored)
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error
    return []
  }
  return Array.isArray(fields) && fields.every((field) => typeof field === 'string') ? fields : []
}

function receiptView(receipt: ReceiptRow): ReceiptView {
  return {
    id: receipt.id,
    content_type: receipt.content_type,
    added: receipt.created_at,
    vendor: receipt.vendor,
    date: receipt.receipt_date,
    total: receipt.total === null ? null : toDecimal(receipt.total),
    currency: receipt.currency,
    sales_tax: receipt.sales_tax === null ? null : toDecimal(receipt.sales_tax),
    description: receipt.description,
    category_hint: receipt.category_hint,
    unclear: unclearFields(receipt.unclear),
  }
}

export async function listTrayReceipts(db: Database, query: TrayQuery = {}): Promise<TrayPage> {
  await requireSynced(db)
  const limit = limitValue(query.limit)
  const cursor = cursorValue(query.cursor, TIME_CURSOR)
  const rows = await db.query<ReceiptRow>(
    `SELECT r.* FROM receipts r
     WHERE ${IS_IN_REVIEW_SQL}
     ${cursor ? 'AND (r.created_at, r.id) < (?, ?)' : ''}
     ORDER BY r.created_at DESC, r.id DESC
     LIMIT ?`,
    [...(cursor ?? []), limit + 1],
  )
  const page = rows.slice(0, limit)
  const last = page.at(-1)
  return {
    receipts: page.map(receiptView),
    next_cursor: rows.length > limit && last ? `${last.created_at}|${last.id}` : null,
  }
}

/** The live expense a receipt is on. Its first conditions only let SQLite use the indexes. */
export async function findExpenseByKey(
  db: Database,
  key: string | null,
): Promise<{ id: string; description: string | null } | null> {
  if (key === null) return null
  const seriesId = key.slice(0, Math.max(0, key.lastIndexOf(':')))
  const [expense] = await db.query<{ id: string; description: string | null }>(
    `SELECT e.id, e.description ${LIVE_EXPENSES}
     WHERE (e.id = ? OR e.source_expense_id = ?)
       AND ${EXPENSE_KEY_SQL} = ? AND e.deleted_at IS NULL`,
    [key, seriesId, key],
  )
  return expense ?? null
}

export async function getReceiptDetails(db: Database, id: string): Promise<ReceiptDetails | null> {
  await requireSynced(db)
  const receipt = await getReceipt(db, id)
  if (!receipt || receipt.deleted_at !== null) return null
  const expense = await findExpenseByKey(db, receipt.expense_key)
  return { ...receiptView(receipt), expense_id: expense?.id ?? null }
}
