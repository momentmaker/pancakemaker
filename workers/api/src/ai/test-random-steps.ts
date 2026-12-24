import {
  belongsToSeries,
  changeRecurrenceDay,
  editExpense,
  getEditableExpense,
  getMonthlySeries,
  removeExpense,
  removeRecurringSeries,
  type EditableExpense,
  type ExpenseEdit,
} from '@pancakemaker/ledger/expense-actions'
import {
  EXPENSE_KEY_SQL,
  expenseOccurrenceKey,
  type ExpenseOccurrence,
} from '@pancakemaker/ledger/expense-key'
import { saveExpenseReview } from '@pancakemaker/ledger/expense-reviews'
import { deleteGroup, GROUPS, type GroupTable } from '@pancakemaker/ledger/group-deletes'
import type { Database } from '@pancakemaker/ledger/interface'
import { tagExpense, untagExpense } from '@pancakemaker/ledger/lenses'
import {
  createCategory,
  createPanel,
  logSyncEntry,
  updateCategory,
} from '@pancakemaker/ledger/queries'
import { changeReceipt, createReceipt, getUnlinkedReceipts } from '@pancakemaker/ledger/receipts'
import { saveNewExpense } from '@pancakemaker/ledger/save-expense'
import type { AiLedger } from './ai-ledger.js'
import type { EditOptions, EditResult } from './edits.js'
import type { Person } from './ledger-copy.js'
import type { TestDevice } from './test-device.js'
import type { ExpenseView } from './reads.js'
import { isRefusedUndo, needsCategory } from './test-known-differences.js'
import type { Random } from './test-random.js'

const DESCRIPTIONS = ['Shoes', 'Bus', 'Tea', 'Milk']
const TAGS = ['work', 'trip', 'sport']
const REPEAT_DAYS = [3, 5, 12, 28]

type Undo = () => Promise<void>

export interface PersonDevice extends TestDevice {
  name: string
  undoLast: Undo | null // the app offers this after a change, until the next one
}

export interface PersonDevices {
  all: PersonDevice[]
}

interface Group {
  id: string
  route_id: string
}

const short = (id: string): string => id.slice(0, 13)
const randomDate = (random: Random): string => `2026-10-${10 + random.below(18)}`
const randomCents = (random: Random): number => 100 * (1 + random.below(5))

// Only the newest few, so that the devices and the AI often work on the same ones.
const categoriesOf = (db: Database): Promise<Group[]> =>
  db.query('SELECT id, route_id FROM categories ORDER BY created_at DESC, id LIMIT 6')

const panelsOf = (db: Database): Promise<Group[]> =>
  db.query('SELECT id, route_id FROM panels WHERE recurrence_type IS NULL ORDER BY id')

const allPanelsOf = (db: Database): Promise<Group[]> =>
  db.query('SELECT id, route_id FROM panels ORDER BY id')

const groupsWithCharges = (db: Database, table: GroupTable): Promise<Group[]> =>
  db.query(
    `SELECT id, route_id FROM ${table} WHERE id IN (
       SELECT e.${GROUPS[table].column} FROM expenses e JOIN panels p ON p.id = e.panel_id
       WHERE p.recurrence_type IS NOT NULL
     ) ORDER BY id`,
  )

// Half of the time the newest, which are often the AI's.
const newestOrAll = <T>(random: Random, newestFirst: T[]): T[] =>
  random.isOneIn(2) ? newestFirst.slice(0, 2) : newestFirst

// What was done, or null when there was nothing to do it with.
type Done = { text: string; undo?: Undo } | null
type Action = (device: PersonDevice, random: Random, devices: PersonDevices) => Promise<Done>

const onExpense =
  (
    work: (expense: EditableExpense, device: PersonDevice, random: Random) => Promise<Done>,
  ): Action =>
  async (device, random) => {
    const { db, userId } = device
    const live = await db.query<{ id: string }>(
      'SELECT id FROM expenses WHERE deleted_at IS NULL ORDER BY updated_at DESC, id',
    )
    if (live.length === 0) return null
    const { id } = random.pick(newestOrAll(random, live))
    const expense = await getEditableExpense(db, userId, id)
    return work(expense!, device, random)
  }

const add: Action = async ({ db, userId }, random) => {
  const category = random.pick(await categoriesOf(db))
  const panels = (await panelsOf(db)).filter((panel) => panel.route_id === category.route_id)
  const { id } = await saveNewExpense(db, userId, {
    amount: randomCents(random),
    currency: 'USD',
    date: randomDate(random),
    description: random.pick(DESCRIPTIONS),
    categoryId: category.id,
    panelId: random.pick(panels).id,
  })
  if (random.isOneIn(2)) await tagExpense(db, userId, id, [random.pick(TAGS)])
  return { text: `adds ${short(id)} to ${short(category.id)}` }
}

async function edit(
  expense: EditableExpense,
  { db, userId }: PersonDevice,
  values: Partial<ExpenseEdit>,
): Promise<Done> {
  const { undo } = await editExpense(db, userId, expense, {
    amount: expense.amount,
    description: expense.description ?? '',
    date: expense.date,
    panelId: expense.panel_id,
    categoryId: expense.category_id,
    ...values,
  })
  return { text: `changes ${short(expense.id)} to ${JSON.stringify(values)}`, undo }
}

const change = onExpense(async (expense, device, random) => {
  if (await needsCategory(device.db, expense)) return null
  const values = [{ amount: randomCents(random) }, { description: random.pick(DESCRIPTIONS) }]
  const dates = belongsToSeries(expense) ? [] : [{ date: randomDate(random) }]
  return edit(expense, device, random.pick<Partial<ExpenseEdit>>([...values, ...dates]))
})

const move = onExpense(async (expense, device, random) => {
  const canChangePanel = !belongsToSeries(expense) && random.isOneIn(3)
  const panel = canChangePanel ? random.pick(await panelsOf(device.db)) : null
  const routeId = panel?.route_id ?? expense.route_id
  const categories = (await categoriesOf(device.db)).filter(({ route_id }) => route_id === routeId)
  if (categories.length === 0) return null
  const categoryId = random.pick(categories).id
  return edit(expense, device, panel ? { panelId: panel.id, categoryId } : { categoryId })
})

const tag = onExpense(async ({ id }, { db, userId }, random) => {
  const name = random.pick(TAGS)
  if (random.isOneIn(2)) {
    await tagExpense(db, userId, id, [name])
    return { text: `tags ${short(id)} with ${name}` }
  }
  await untagExpense(db, userId, id, name)
  return { text: `takes the tag ${name} off ${short(id)}` }
})

const remove = onExpense(async (expense, { db, userId }) => {
  const { undo } = await removeExpense(db, userId, expense)
  return { text: `deletes ${short(expense.id)}`, undo }
})

const undoLast: Action = async (device) => {
  const undo = device.undoLast!
  device.undoLast = null
  try {
    await undo()
    return { text: 'undoes that' }
  } catch (error) {
    if (isRefusedUndo(error)) return null
    throw error
  }
}

async function attachTo(
  expense: ExpenseOccurrence,
  { db, userId }: PersonDevice,
): Promise<{ text: string }> {
  const id = crypto.randomUUID()
  const expenseKey = expenseOccurrenceKey(expense)
  await createReceipt(db, userId, { id, expenseKey, contentType: 'image/jpeg', byteSize: 100 })
  return { text: `attaches ${short(id)} to ${short(expense.id)}` }
}

const attach = onExpense(attachTo)

// In a category that an AI added, so that an undo can delete it.
const removeWhileAttaching: Action = async (device, random, { all }) => {
  const other = all.find((another) => another !== device)!
  const inAiCategory = (db: Database): Promise<{ id: string }[]> =>
    db.query(
      `SELECT e.id FROM expenses e JOIN categories c ON c.id = e.category_id
       WHERE e.deleted_at IS NULL AND c.name LIKE 'Ai %' ORDER BY e.id`,
    )
  const there = new Set((await inAiCategory(other.db)).map(({ id }) => id))
  const onBoth = (await inAiCategory(device.db)).filter(({ id }) => there.has(id))
  if (onBoth.length === 0) return null
  const { id } = random.pick(onBoth)
  const expense = (await getEditableExpense(device.db, device.userId, id))!
  const { undo } = await removeExpense(device.db, device.userId, expense)
  const { text } = await attachTo(expense, other)
  return { text: `deletes ${short(id)} while the ${other.name} ${text}`, undo }
}

const receiptsOf = (db: Database, where: string): Promise<{ id: string }[]> =>
  db.query(
    `SELECT id FROM receipts WHERE deleted_at IS NULL AND ${where} ORDER BY updated_at DESC, id`,
  )

const detach: Action = async (device, random, devices) => {
  const { db, userId } = device
  const receipts = await receiptsOf(db, 'true')
  if (receipts.length === 0) return attach(device, random, devices)
  const { id } = random.pick(newestOrAll(random, receipts))
  await changeReceipt(db, userId, id, { deleted_at: new Date().toISOString() })
  return {
    text: `removes the receipt ${short(id)}`,
    undo: () => changeReceipt(db, userId, id, { deleted_at: null }),
  }
}

// Any expense, also a charge, by itself or with its category or panel.
const removeUnderReceipt: Action = async (device, random, { all }) => {
  const other = all.find((another) => another !== device)!
  const live = (db: Database): Promise<{ id: string; category_id: string; panel_id: string }[]> =>
    db.query(
      `SELECT id, category_id, panel_id FROM expenses WHERE deleted_at IS NULL
       ORDER BY updated_at DESC, id`,
    )
  const there = new Set((await live(other.db)).map(({ id }) => id))
  const onBoth = (await live(device.db)).filter(({ id }) => there.has(id))
  if (onBoth.length === 0) return null
  const { id, category_id, panel_id } = random.pick(newestOrAll(random, onBoth))
  const expense = (await getEditableExpense(device.db, device.userId, id))!
  const { text } = await attachTo(expense, other)
  const meanwhile = `while the ${other.name} ${text}`
  if (random.isOneIn(2)) {
    const { undo } = await removeExpense(device.db, device.userId, expense)
    return { text: `deletes ${short(id)} ${meanwhile}`, undo }
  }
  const [table, groupId] = random.pick<[GroupTable, string]>([
    ['categories', category_id],
    ['panels', panel_id],
  ])
  const done = await deleteOne(device, random, table, groupId)
  return { text: `${done?.text ?? 'does nothing'} ${meanwhile}` }
}

// Also one that the AI removed, when its expense is still there.
const bringBack: Action = async ({ db, userId }, random) => {
  const removed = await db.query<{ id: string }>(
    `SELECT id FROM receipts WHERE deleted_at IS NOT NULL AND (
       expense_key IS NULL
       OR expense_key IN (SELECT ${EXPENSE_KEY_SQL} FROM expenses e WHERE e.deleted_at IS NULL)
     ) ORDER BY updated_at DESC, id LIMIT 2`,
  )
  if (removed.length === 0) return null
  const { id } = random.pick(removed)
  await changeReceipt(db, userId, id, { deleted_at: null })
  return {
    text: `brings back the receipt ${short(id)}`,
    undo: () => changeReceipt(db, userId, id, { deleted_at: new Date().toISOString() }),
  }
}

const photograph: Action = async ({ db, userId }) => {
  const id = crypto.randomUUID()
  await createReceipt(db, userId, {
    id,
    expenseKey: null,
    contentType: 'image/jpeg',
    byteSize: 100,
  })
  return { text: `adds ${short(id)} to the tray` }
}

const attachFromTray = onExpense(async (expense, { db, userId }, random) => {
  const tray = await getUnlinkedReceipts(db)
  if (tray.length === 0) return null
  const { id, expense_key } = random.pick(tray)
  await changeReceipt(db, userId, id, { expense_key: expenseOccurrenceKey(expense) })
  return {
    text: `attaches ${short(id)} from the tray to ${short(expense.id)}`,
    undo: () => changeReceipt(db, userId, id, { expense_key }),
  }
})

const scan: Action = async ({ db, userId }, random) => {
  const receipts = await receiptsOf(db, 'true')
  if (receipts.length === 0) return null
  const { id } = random.pick(newestOrAll(random, receipts))
  const details = { vendor: random.pick(DESCRIPTIONS), total: randomCents(random), currency: 'USD' }
  await changeReceipt(db, userId, id, { ...details, unclear: '["total"]', scan_status: 'done' })
  return { text: `scans the receipt ${short(id)}: ${JSON.stringify(details)}` }
}

const review = onExpense(async (expense, { db, userId }, random) => {
  await saveExpenseReview(db, userId, expense, { planned_uses: 1 + random.below(5) })
  return { text: `reviews ${short(expense.id)}` }
})

const categoriesOrPanels = (random: Random): GroupTable =>
  random.isOneIn(4) ? 'panels' : 'categories'

const addGroup: Action = async ({ db, userId }, random) => {
  const table = categoriesOrPanels(random)
  const { route_id } = random.pick(await categoriesOf(db))
  const name = `Own ${random.below(1000)}`
  const group =
    table === 'panels'
      ? await createPanel(db, route_id, name, 'USD', 9)
      : await createCategory(db, route_id, name, '#38bdf8', 20)
  await logSyncEntry(db, userId, table, group.id, 'create', { ...group })
  return { text: `adds ${short(group.id)} to the ${table}` }
}

const rename: Action = async ({ db, userId }, random) => {
  const { id } = random.pick(newestOrAll(random, await categoriesOf(db)))
  const values = random.pick([{ name: `Renamed ${random.below(1000)}` }, { color: '#f97316' }])
  const category = await updateCategory(db, id, values)
  await logSyncEntry(db, userId, 'categories', id, 'update', { ...category })
  return { text: `changes ${short(id)} to ${JSON.stringify(values)}` }
}

const removeGroup: Action = async (device, random) => {
  const { db } = device
  const table = categoriesOrPanels(random)
  const groupsOf = table === 'panels' ? allPanelsOf : categoriesOf
  const withCharges = await groupsWithCharges(db, table)
  const isOfSeries = withCharges.length > 0 && random.isOneIn(2)
  const { id } = random.pick(isOfSeries ? withCharges : await groupsOf(db))
  return deleteOne(device, random, table, id)
}

async function deleteOne(
  { db, userId }: PersonDevice,
  random: Random,
  table: GroupTable,
  id: string,
): Promise<Done> {
  const groupsOf = table === 'panels' ? allPanelsOf : categoriesOf
  const [group] = await db.query<Group & { is_default?: number }>(
    `SELECT * FROM ${table} WHERE id = ?`,
    [id],
  )
  if (!group || group.is_default === 1) return null
  const others = (await groupsOf(db)).filter(
    (other) => other.id !== id && other.route_id === group.route_id,
  )
  // A route always has a category to put an expense in.
  if (others.length === 0) return null
  const target = random.isOneIn(2) ? random.pick(others).id : null
  await deleteGroup(db, userId, table, id, target)
  const expenses = target ? `moves its expenses to ${short(target)}` : 'its expenses'
  return { text: `deletes ${short(id)} from the ${table} and ${expenses}` }
}

const onCharge =
  (
    work: (charge: EditableExpense, device: PersonDevice, random: Random) => Promise<Done>,
  ): Action =>
  async (device, random) => {
    const { db, userId } = device
    const charges = await db.query<{ id: string }>(
      `SELECT charge.id FROM expenses charge
     JOIN expenses original ON original.id = charge.source_expense_id
     WHERE charge.deleted_at IS NULL AND original.deleted_at IS NULL ORDER BY charge.id`,
    )
    if (charges.length === 0) return null
    const charge = (await getEditableExpense(db, userId, random.pick(charges).id))!
    return work(charge, device, random)
  }

const stopSeries = onCharge(async (charge, { db, userId }) => {
  const { undo } = await removeRecurringSeries(db, userId, charge)
  return { text: `stops the series of ${short(charge.id)} from ${charge.date}`, undo }
})

const moveSeries = onCharge(async (charge, { db, userId }, random) => {
  if (!(await getMonthlySeries(db, userId, charge))) return null
  const day = random.pick(REPEAT_DAYS)
  const { undo } = await changeRecurrenceDay(db, userId, charge, day)
  return { text: `moves the series of ${short(charge.id)} to day ${day}`, undo }
})

const PERSON_ACTIONS: [weight: number, action: Action][] = [
  [3, add],
  [4, change],
  [3, move],
  [2, tag],
  [3, remove],
  [1, attach],
  [4, removeWhileAttaching],
  [3, removeUnderReceipt],
  [4, detach],
  [3, bringBack],
  [2, photograph],
  [2, attachFromTray],
  [1, scan],
  [2, review],
  [2, addGroup],
  [2, rename],
  [2, removeGroup],
  [1, stopSeries],
  [2, moveSeries],
]
const WEIGHTED_ACTIONS = PERSON_ACTIONS.flatMap(([weight, action]) =>
  Array.from({ length: weight }, () => action),
)

/** Does something at random, and says what. Null when there was nothing to do it with. */
export async function personActs(
  device: PersonDevice,
  random: Random,
  devices: PersonDevices,
): Promise<string | null> {
  const isUndo = device.undoLast !== null && random.isOneIn(3)
  const action = isUndo ? undoLast : random.pick(WEIGHTED_ACTIONS)
  const done = await action(device, random, devices)
  if (!done) return null
  device.undoLast = done.undo ?? null
  return done.text
}

interface AiTurn {
  ledger: AiLedger
  person: Person
  connectionId: string
  options: EditOptions
  random: Random
  lastReceipt: { id: string; from: unknown } | null // that an AI changed, and where it was before
}

/** Lets the AI link, move, correct or remove a receipt. Null when there is none. */
async function aiChangesReceipt(
  { ledger, person, connectionId, options, random, lastReceipt }: AiTurn,
  expenses: ExpenseView[],
): Promise<EditResult | null> {
  const allAttached = expenses.flatMap(({ id, version, receipts }) =>
    receipts.map((receipt_id) => ({ receipt_id, expense_id: id, version })),
  )
  // Half of the time the same one again, so that two batches often change one receipt.
  const again = allAttached.filter(({ receipt_id }) => receipt_id === lastReceipt?.id)
  const attached = again.length > 0 && random.isOneIn(2) ? again : allAttached
  if (attached.length > 0 && random.isOneIn(3)) {
    return ledger.removeReceipt(person, connectionId, random.pick(attached), options)
  }
  const tray = (await ledger.trayReceipts(person)).receipts.map(({ id }) => ({
    receipt_id: id,
    expense_id: undefined,
  }))
  const choices = tray.length > 0 && random.isOneIn(2) ? tray : [...attached, ...tray]
  if (choices.length === 0) return null
  const { receipt_id, expense_id: from_expense_id } = random.pick(choices)
  const isBefore = expenses.filter(
    ({ id }) => receipt_id === lastReceipt?.id && id === lastReceipt.from,
  )
  const goesBack = isBefore.length > 0 && random.isOneIn(2)
  const { id, version } = random.pick(goesBack ? isBefore : newestOrAll(random, expenses))
  const details = random.isOneIn(2)
    ? { vendor: random.pick(DESCRIPTIONS), total: `${1 + random.below(5)}`, currency: 'USD' }
    : {}
  const item = { receipt_id, expense_id: id, version, from_expense_id, ...details }
  return ledger.linkReceipt(person, connectionId, { ...item, extra: !random.isOneIn(4) }, options)
}

/** Lets the AI say that a file for an expense will follow. Null when it can't. */
export async function aiExpectsFile({
  ledger,
  person,
  connectionId,
  options,
  random,
}: AiTurn): Promise<{ id: string; batch: string } | null> {
  const { expenses } = await ledger.search(person, { limit: 100 })
  if (expenses.length === 0) return null
  const item = {
    expense_id: random.pick(newestOrAll(random, expenses)).id,
    file_name: `${random.below(3)}.jpg`,
    vendor: random.isOneIn(2) ? random.pick(DESCRIPTIONS) : undefined,
    extra: random.isOneIn(2),
  }
  const { batch, receipts } = await ledger.expectReceipts(person, connectionId, [item], options)
  return batch === null ? null : { id: receipts[0].id!, batch }
}

/** Lets the AI save something at random. Nothing is saved when one of its items is refused. */
export async function aiActs(turn: AiTurn): Promise<EditResult> {
  const { ledger, person, connectionId, options, random } = turn
  const { expenses } = await ledger.search(person, { limit: 100 })
  const { routes } = await ledger.overview(person)
  const categories = routes.flatMap((route) => route.categories.slice(-4))
  const oneToThree = <T>(make: (index: number) => T): T[] =>
    Array.from({ length: 1 + random.below(3) }, (_, index) => make(index))
  const randomAmount = (): string => `${1 + random.below(5)}`
  const someExpenses = (): { id: string; version: string }[] =>
    [...new Set(oneToThree(() => random.pick(expenses)))].map(({ id, version }) => ({
      id,
      version,
    }))

  if (expenses.length > 0 && random.isOneIn(3)) {
    const result = await aiChangesReceipt(turn, expenses)
    if (result) return result
  }
  const charges = expenses.filter(({ recurring }) => recurring)
  if (charges.length > 0 && random.isOneIn(7)) {
    const { id, version } = random.pick(charges)
    const values = random.isOneIn(3) ? { stop_after: true } : { day: random.pick(REPEAT_DAYS) }
    return ledger.updateRecurring(person, connectionId, [{ id, version, ...values }], options)
  }
  const kind = random.below(9)
  if (kind === 0) {
    const category = { route: 'personal' as const, name: `Ai ${random.below(1000)}` }
    return ledger.createCategory(person, connectionId, category, options)
  }
  if (kind <= 2 || expenses.length === 0) {
    const items = oneToThree((index) => ({
      date: randomDate(random),
      amount: randomAmount(),
      currency: 'USD',
      category_id: random.pick(categories).id,
      description: random.pick(DESCRIPTIONS),
      tags: random.isOneIn(2) ? [random.pick(TAGS)] : [],
      external_id: random.isOneIn(2) ? `statement-${index}-${random.below(4)}` : undefined,
      allow_duplicate: true,
    }))
    return ledger.addExpenses(person, connectionId, items, options)
  }
  if (kind <= 4) return ledger.deleteExpenses(person, connectionId, someExpenses(), options)
  const items = someExpenses().map((expense) => ({
    ...expense,
    ...random.pick([
      { amount: randomAmount() },
      { description: random.pick(DESCRIPTIONS) },
      { date: randomDate(random) },
      { tags: [random.pick(TAGS)] },
      { category_id: random.pick(categories).id },
      { category_id: random.pick(categories).id },
    ]),
  }))
  return ledger.updateExpenses(person, connectionId, items, options)
}

export function describeChanges({ changes }: EditResult): string {
  return changes
    .map(({ kind, id, after }) => `${kind} ${short(id!)} ${JSON.stringify(after)}`)
    .join(', ')
}
