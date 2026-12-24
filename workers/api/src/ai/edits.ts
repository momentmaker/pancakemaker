import { CATEGORY_COLORS } from '@pancakemaker/shared'
import { derivedId } from '@pancakemaker/ledger/derived-id'
import {
  belongsToSeries,
  editExpense,
  ExpenseEditError,
  getEditableExpense,
  removeExpense,
  startsSeries,
  type EditableExpense,
} from '@pancakemaker/ledger/expense-actions'
import type { Database } from '@pancakemaker/ledger/interface'
import { setExpenseTags } from '@pancakemaker/ledger/lenses'
import {
  createCategory,
  getCategoriesByRoute,
  getRoutesByUser,
  logSyncEntry,
  restoreExpense,
} from '@pancakemaker/ledger/queries'
import { saveNewExpense } from '@pancakemaker/ledger/save-expense'
import type { EarlierAddition } from './batches.js'
import {
  checkStoredDescription,
  choosePanel,
  findCategory,
  readAmount,
  readCategoryName,
  readCurrency,
  readDate,
  readDescription,
  readExternalId,
  readTags,
  type Problem,
} from './edit-input.js'
import { InvalidEditError } from './errors.js'
import { overwriteExpense, type ExpenseValues } from './overwrite-expense.js'
import {
  findSimilarDeleted,
  findSimilarExpenses,
  getExpense,
  type ExpenseView,
  type SimilarExpense,
} from './reads.js'
import {
  changeView,
  isSameExpense,
  readCategory,
  readExpense,
  type Change,
  type ChangeView,
  type ExpenseSnapshot,
} from './snapshots.js'

export type { ChangeView } from './snapshots.js'

export const MAX_ITEMS = 100

export interface EditOptions {
  summary?: string
  batch?: string
  preview?: boolean
}

export interface NewExpense {
  date: string
  amount: string
  currency: string
  category_id: string
  panel_id?: string
  description?: string
  tags?: string[]
  external_id?: string
  allow_duplicate?: boolean
}

export interface ExpenseChange {
  id: string
  version: string
  date?: string
  amount?: string
  category_id?: string
  panel_id?: string
  description?: string
  tags?: string[] // replaces all of them
}

export interface ExpenseRef {
  id: string
  version: string
}

export interface NewCategory {
  route: 'personal' | 'business'
  name: string
}

export interface EditResult {
  status: 'saved' | 'preview' | 'nothing_saved'
  batch: string | null
  changes: (ChangeView & { item: number })[]
  skipped: {
    item: number
    id: string
    reason: 'already_added' | 'deleted' | 'no_change'
  }[]
  possible_duplicates: { item: number; existing: SimilarExpense[] }[]
  problems: { item: number; message: string; current?: ExpenseView }[]
}

/** What working out an addition needs from D1. */
export interface EditContext {
  // Of the expenses in externalExpenseIds and deletedLikeAdditions.
  earlierAdditions: ReadonlyMap<string, EarlierAddition>
  addedInBatch: ReadonlySet<string>
}

export interface PlannedChange {
  change: Change
  version: string | null
}

export interface EditPlan extends Pick<EditResult, 'skipped' | 'possible_duplicates' | 'problems'> {
  changes: (PlannedChange & { item: number })[]
}

export type Outcome =
  | PlannedChange
  | { changes: PlannedChange[] } // in the order they were made
  | { skipped: EditResult['skipped'][number]['reason']; id: string }
  | { existing: SimilarExpense[] }
  | null // it has problems

export const UNKNOWN_EXPENSE =
  'No expense has this ID. It may have been deleted. Use search_expenses to find it'
const CHANGED_EXPENSE =
  'This expense changed since you read it. Look at current, and use its version if the change is still right'
const REPEATED_EXPENSE = 'This expense is in the call more than once'
const REPEATED_EXTERNAL_ID = 'external_id is used more than once in this call'
const FIRST_CHARGE =
  'This is the first charge of a series that still runs, so deleting it would stop the series. If the person wants that, stop it with update_recurring first'

export function canSave(plan: EditPlan): boolean {
  return (
    plan.changes.length > 0 && plan.problems.length === 0 && plan.possible_duplicates.length === 0
  )
}

export function editResult(
  plan: EditPlan,
  status: EditResult['status'],
  batch: string | null,
): EditResult {
  const { skipped, possible_duplicates, problems } = plan
  const shown = status === 'nothing_saved' ? [] : plan.changes
  const changes = shown.map(({ item, change, version }) => {
    const view = changeView(change, version)
    if (status !== 'preview') return { item, ...view }
    return { item, ...view, id: view.kind === 'added' ? null : view.id, version: null }
  })
  return { status, batch, changes, skipped, possible_duplicates, problems }
}

// Every item is checked, also after one has a problem, so that one answer lists them all.
export async function planItems<T>(
  items: T[],
  work: (item: T, problems: Problem[]) => Promise<Outcome>,
): Promise<EditPlan> {
  if (items.length < 1 || items.length > MAX_ITEMS) {
    throw new InvalidEditError(`A call takes 1 to ${MAX_ITEMS} items`)
  }
  const plan: EditPlan = { changes: [], skipped: [], possible_duplicates: [], problems: [] }
  for (const [item, input] of items.entries()) {
    const problems: Problem[] = []
    try {
      const outcome = await work(input, problems)
      if (outcome === null) plan.problems.push(...problems.map((found) => ({ item, ...found })))
      else if ('change' in outcome) plan.changes.push({ item, ...outcome })
      else if ('changes' in outcome) {
        plan.changes.push(...outcome.changes.map((planned) => ({ item, ...planned })))
      } else if ('existing' in outcome) plan.possible_duplicates.push({ item, ...outcome })
      else plan.skipped.push({ item, id: outcome.id, reason: outcome.skipped })
    } catch (error) {
      if (!(error instanceof ExpenseEditError)) throw error
      plan.problems.push({ item, message: error.message })
    }
  }
  return plan
}

export async function changedExpense(
  tx: Database,
  id: string,
  before: ExpenseSnapshot | null,
): Promise<PlannedChange> {
  const after = await readExpense(tx, id)
  const saved = await getExpense(tx, id)
  return { change: { table: 'expenses', id, before, after }, version: saved?.version ?? null }
}

const externalExpenseId = (userId: string, externalId: string): Promise<string> =>
  derivedId(`ai:${userId}:${externalId}`)

/** The IDs that additions with an external_id get. */
export function externalExpenseIds(
  userId: string,
  items: Pick<NewExpense, 'external_id'>[],
): Promise<string[]> {
  const externalIds = items.flatMap((item) => item.external_id?.trim() || [])
  return Promise.all(externalIds.map((externalId) => externalExpenseId(userId, externalId)))
}

/** The deleted expenses that additions can be possible duplicates of. */
export function deletedLikeAdditions(db: Database, items: NewExpense[]): Promise<string[]> {
  // An item that can't be read matches nothing here, and planAdditions lists its problems.
  const wanted = items
    .filter((item) => !item.allow_duplicate)
    .map(({ date, amount, currency }) => ({
      date: readDate(date, []),
      amount: readAmount(amount, []),
      currency: readCurrency(currency, []),
    }))
  return findSimilarDeleted(db, wanted)
}

async function checkNewExpense(
  tx: Database,
  input: NewExpense,
  problems: Problem[],
): Promise<ExpenseValues | null> {
  const date = readDate(input.date, problems)
  const amount = readAmount(input.amount, problems)
  const currency = readCurrency(input.currency, problems)
  const description = readDescription(input.description ?? '', problems)
  const tags = readTags(input.tags ?? [], problems)
  const category = await findCategory(tx, input.category_id, problems)
  const wish = { panelId: input.panel_id, routeId: category?.route_id, currency }
  const panelId = await choosePanel(tx, wish, problems)
  if (problems.length > 0 || !currency || !category || !panelId) return null
  return { date, amount, currency, description, tags, categoryId: category.id, panelId }
}

async function saveExpense(
  tx: Database,
  userId: string,
  id: string | undefined,
  expense: ExpenseValues,
): Promise<string> {
  const { tags, description, ...values } = expense
  const saved = await saveNewExpense(
    tx,
    userId,
    { ...values, id, description: description ?? undefined },
    { parseTags: false },
  )
  await setExpenseTags(tx, userId, saved.id, tags)
  return saved.id
}

// The devices still have the deleted row, so they need its new values as an update.
async function bringBack(
  tx: Database,
  userId: string,
  id: string,
  expense: ExpenseValues,
): Promise<string> {
  await restoreExpense(tx, id)
  await overwriteExpense(tx, userId, id, expense)
  return id
}

export const ifGiven = <T, R>(value: T | undefined, read: (given: T) => R): R | undefined =>
  value === undefined ? undefined : read(value)

export async function planAdditions(
  tx: Database,
  userId: string,
  items: NewExpense[],
  context: EditContext,
): Promise<EditPlan> {
  const externalIds = new Set<string>()
  const added = new Set(context.addedInBatch)
  const undone = new Set(
    [...context.earlierAdditions].filter(([, state]) => state === 'undone').map(([id]) => id),
  )
  return planItems(items, async (input, problems) => {
    const externalId = ifGiven(input.external_id, (value) => readExternalId(value, problems))
    if (externalId !== undefined && externalIds.has(externalId)) {
      problems.push({ message: REPEATED_EXTERNAL_ID })
      return null
    }
    let removedId: string | undefined
    let newId: string | undefined
    if (externalId !== undefined) {
      externalIds.add(externalId)
      const id = await externalExpenseId(userId, externalId)
      const [row] = await tx.query<{ deleted_at: string | null }>(
        'SELECT deleted_at FROM expenses WHERE id = ?',
        [id],
      )
      if (row?.deleted_at === null) return { skipped: 'already_added', id }
      // Without a row, it went for good with its category or panel.
      const addition = context.earlierAdditions.get(id)
      if (addition !== 'undone' && (row || addition)) return { skipped: 'deleted', id }
      if (row) removedId = id
      else newId = id
    }

    const expense = await checkNewExpense(tx, input, problems)
    if (!expense) return null
    if (!input.allow_duplicate) {
      const existing = await findSimilarExpenses(tx, expense, { added, undone })
      if (existing.length > 0) return { existing }
    }
    const id =
      removedId === undefined
        ? await saveExpense(tx, userId, newId, expense)
        : await bringBack(tx, userId, removedId, expense)
    added.add(id)
    return changedExpense(tx, id, null)
  })
}

/** Finds the expense an item is about, when it's still the one the AI read. */
export function currentExpenses(
  tx: Database,
  userId: string,
): (ref: ExpenseRef, problems: Problem[]) => Promise<EditableExpense | null> {
  const seen = new Set<string>()
  return async ({ id, version }, problems) => {
    if (seen.has(id)) {
      problems.push({ message: REPEATED_EXPENSE })
      return null
    }
    seen.add(id)
    const live = await getEditableExpense(tx, userId, id)
    if (!live || live.deleted_at !== null) {
      problems.push({ message: UNKNOWN_EXPENSE })
      return null
    }
    const current = await getExpense(tx, id)
    if (current?.version !== version) {
      problems.push({ message: CHANGED_EXPENSE, current: current ?? undefined })
      return null
    }
    return live
  }
}

async function choosePlace(
  tx: Database,
  live: EditableExpense,
  input: ExpenseChange,
  problems: Problem[],
): Promise<{ categoryId: string; panelId: string } | null> {
  const category = await findCategory(tx, input.category_id ?? live.category_id, problems)
  const routeId = category?.route_id
  const wantedPanelId = input.panel_id ?? live.panel_id
  const staysInPanel = wantedPanelId === live.panel_id && routeId === live.route_id
  // What can change on a charge of a series is the app's own rule.
  if (category && (staysInPanel || belongsToSeries(live))) {
    return { categoryId: category.id, panelId: wantedPanelId }
  }
  const wish = { panelId: input.panel_id, routeId, currency: live.currency }
  const panelId = await choosePanel(tx, wish, problems)
  return category && panelId ? { categoryId: category.id, panelId } : null
}

export async function planUpdates(
  tx: Database,
  userId: string,
  items: ExpenseChange[],
): Promise<EditPlan> {
  const findCurrent = currentExpenses(tx, userId)
  return planItems(items, async (input, problems) => {
    const date = ifGiven(input.date, (value) => readDate(value, problems))
    const amount = ifGiven(input.amount, (value) => readAmount(value, problems))
    const description = ifGiven(input.description, (value) => readDescription(value, problems))
    const before = await readExpense(tx, input.id)
    const tags = ifGiven(input.tags, (values) => readTags(values, problems, before?.tags))
    const live = await findCurrent(input, problems)
    const place = live && (await choosePlace(tx, live, input, problems))
    if (!live || !before) return null

    const target: ExpenseSnapshot = {
      ...before,
      date: date ?? before.date,
      amount: amount ?? before.amount,
      description: description === undefined ? before.description : description,
      category_id: place?.categoryId ?? before.category_id,
      panel_id: place?.panelId ?? before.panel_id,
      tags: tags ?? before.tags,
    }
    const isChanged = !place || !isSameExpense(target, before)
    if (isChanged && description === undefined) checkStoredDescription(live.description, problems)
    if (problems.length > 0 || !place) return null
    if (!isChanged) return { skipped: 'no_change', id: input.id }

    const edit = { ...place, date: target.date, amount: target.amount }
    await editExpense(
      tx,
      userId,
      live,
      { ...edit, description: target.description ?? '' },
      { parseTags: false },
    )
    if (tags) await setExpenseTags(tx, userId, input.id, tags)
    return changedExpense(tx, input.id, before)
  })
}

export async function planDeletions(
  tx: Database,
  userId: string,
  items: ExpenseRef[],
): Promise<EditPlan> {
  const findCurrent = currentExpenses(tx, userId)
  return planItems(items, async (input, problems) => {
    const live = await findCurrent(input, problems)
    if (!live) return null
    if (startsSeries(live, live.panel_recurrence_type)) {
      problems.push({ message: FIRST_CHARGE })
      return null
    }
    const before = await readExpense(tx, input.id)
    await removeExpense(tx, userId, live)
    return changedExpense(tx, input.id, before)
  })
}

export async function planCategory(
  tx: Database,
  userId: string,
  input: NewCategory,
): Promise<EditPlan> {
  return planItems([input], async (item, problems) => {
    const name = readCategoryName(item.name, problems)
    const route = (await getRoutesByUser(tx, userId)).find(({ type }) => type === item.route)
    if (!route) problems.push({ message: 'route must be personal or business' })
    const categories = route ? await getCategoriesByRoute(tx, route.id) : []
    const same = categories.find(
      (category) => category.name.trim().toLowerCase() === name.toLowerCase(),
    )
    if (same) {
      problems.push({
        message: `This route already has the category ${same.name}. Its ID is ${same.id}`,
      })
    }
    if (problems.length > 0 || !route) return null

    const used = new Set(categories.map((category) => category.color.toLowerCase()))
    const color = CATEGORY_COLORS.find((free) => !used.has(free)) ?? CATEGORY_COLORS[0]
    const added = await createCategory(tx, route.id, name, color, categories.length)
    await logSyncEntry(tx, userId, 'categories', added.id, 'create', { ...added })
    const after = (await readCategory(tx, added.id))!
    return {
      change: { table: 'categories', id: added.id, before: null, after },
      version: null,
    }
  })
}
