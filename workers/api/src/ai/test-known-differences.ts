import { ExpenseEditError, type EditableExpense } from '@pancakemaker/ledger/expense-actions'
import { GROUPS } from '@pancakemaker/ledger/group-deletes'
import type { Database, DatabaseRow } from '@pancakemaker/ledger/interface'
import type { SyncPullEntry } from '@pancakemaker/ledger/sync-entry'
import { positionOf, type FailedEntry, type TestDevice } from './test-device.js'

// What the app does, also without an AI, and the random test therefore leaves out. Nothing else is
// left out.
//
// Devices can end up with different rows in these cases:
//
// 1. A charge of a series is added, changed, moved or deleted on one device while another one, or
//    the undo of an AI's batch, deletes a category or panel that the series was in. That charge can
//    then stay on one device only, or be in another category. With only the first charge changed,
//    the same goes for the others if it was deleted with the group or the end of the series changed.
//    Without such a change, the charges are compared like all others.
// 2. The first charge of a series goes with its category or panel. Its row and those of deleted
//    charges, which nothing shows, can stay on some devices.
// 3. A deleted category comes back, because another device had put an expense in it, and is also
//    renamed or recolored. It can keep its old name or color on some devices.
// 4. A deleted category or panel can stay behind on one device, without any expenses.
//
// These are refused or skipped, with the same rows everywhere:
//
// 5. A tag can come after its expense went for good with a category or panel, or for a charge that
//    this device doesn't have because of 1.
// 6. Moved to the other route on one device, an expense can get a category of its old route when
//    another device deletes the category it had. The app then asks for a category first.
// 7. Undo of a change fails when the expense changed on another device, or when its old category
//    or panel was deleted there.

type Tables = Record<string, DatabaseRow[]>

type Writers = Pick<TestDevice, 'readBefore'>[]

/** Whether both were written without knowing of the other. The AI knows of all that came before. */
function areCrossed(a: SyncPullEntry, b: SyncPullEntry, devices: Writers): boolean {
  const [writerOfA, writerOfB] = [a, b].map(({ id }) =>
    devices.find(({ readBefore }) => readBefore!.has(id)),
  )
  if (writerOfA === writerOfB) return false
  const readBeforeA = writerOfA?.readBefore!.get(a.id) ?? positionOf(a)
  const readBeforeB = writerOfB?.readBefore!.get(b.id) ?? positionOf(b)
  return positionOf(b) > readBeforeA && positionOf(a) > readBeforeB
}

interface CrossedCharges {
  crossed: Set<unknown> // the ones with such a change of their own
  withTheirFirst: Set<unknown> // the first charges that the others go with
  goneWithGroup: Set<unknown>
}

function crossedCharges(log: SyncPullEntry[], devices: Writers): CrossedCharges {
  const changes = log
    .filter(({ table_name }) => table_name === 'expenses')
    .map((entry) => ({ entry, values: JSON.parse(entry.payload) as DatabaseRow }))
  const seriesOf = new Map<unknown, unknown>()
  for (const { entry, values } of changes) {
    const first = values.source_expense_id
    if (first) seriesOf.set(entry.record_id, first).set(first, first)
  }
  const groupsOf = new Map<unknown, Set<unknown>>()
  const goneWithGroup = new Set<unknown>()
  for (const { entry, values } of changes) {
    const series = seriesOf.get(entry.record_id)
    const groups = groupsOf.get(series) ?? new Set()
    groupsOf.set(series, groups.add(values.category_id).add(values.panel_id))
    if (values.deletedWith) goneWithGroup.add(entry.record_id)
  }
  const groupDeletes = log.filter(
    ({ table_name, action }) => action === 'delete' && table_name in GROUPS,
  )
  const crossed = new Set<unknown>()
  const withTheirFirst = new Set<unknown>()
  for (const { entry, values } of changes) {
    const { record_id: id } = entry
    const groups = groupsOf.get(seriesOf.get(id))
    const isCrossed = groupDeletes.some(
      (deletion) => groups?.has(deletion.record_id) && areCrossed(entry, deletion, devices),
    )
    if (!seriesOf.has(id) || !isCrossed) continue
    crossed.add(id)
    const changesEnd = entry.action === 'update' && 'recurrence_end_date' in values
    if (changesEnd || goneWithGroup.has(id)) withTheirFirst.add(id)
  }
  return { crossed, withTheirFirst, goneWithGroup }
}

/** Cases 1 and 2: without the rows of those charges. */
export function withoutCrossedCharges(
  tables: Tables,
  log: SyncPullEntry[],
  devices: Writers,
): Tables {
  const { crossed, withTheirFirst, goneWithGroup } = crossedCharges(log, devices)
  const isLeftOut = ({ id, source_expense_id: first, deleted_at }: DatabaseRow): boolean =>
    crossed.has(id) ||
    withTheirFirst.has(first) ||
    (deleted_at !== null && (goneWithGroup.has(id) || goneWithGroup.has(first)))
  const leftOut = new Set(tables.expenses.filter(isLeftOut).map(({ id }) => id))
  return {
    ...tables,
    expenses: tables.expenses.filter(({ id }) => !leftOut.has(id)),
    expense_tags: tables.expense_tags.filter(({ expense_id }) => !leftOut.has(expense_id)),
  }
}

/** Case 3: the ones with a change that a device didn't know of when it deleted them. */
function changedAroundDelete(table: string, log: SyncPullEntry[]): Set<unknown> {
  const lastChange = new Map<string, string>()
  const deleted = new Set<string>()
  const found = new Set<unknown>()
  for (const { table_name, action, record_id: id, payload } of log) {
    if (table_name !== table) continue
    const values = JSON.parse(payload) as { updated_at: string; group?: { updated_at: string } }
    if (action === 'update') {
      lastChange.set(id, values.updated_at)
      if (deleted.has(id)) found.add(id)
    } else if (action === 'delete') {
      deleted.add(id)
      const known = lastChange.get(id)
      if (known && known !== values.group?.updated_at) found.add(id)
    }
  }
  return found
}

/** Cases 3 and 4: the names of those, and the empty ones of what was deleted at some point. */
export function withoutKnownDifferences(tables: Tables, log: SyncPullEntry[]): Tables {
  const compared = { ...tables }
  for (const [table, { column }] of Object.entries(GROUPS)) {
    const deletedOnce = new Set<unknown>(
      log
        .filter((entry) => entry.table_name === table && entry.action === 'delete')
        .map((entry) => entry.record_id),
    )
    const changed = changedAroundDelete(table, log)
    const inUse = new Set(tables.expenses.map((expense) => expense[column]))
    compared[table] = tables[table]
      .filter(({ id }) => !deletedOnce.has(id) || inUse.has(id))
      .map((row) => (changed.has(row.id) ? { ...row, name: '', color: '', updated_at: '' } : row))
  }
  return compared
}

/** Case 5: whether this entry is a tag of such an expense. */
export const isTagOfGoneExpense =
  (readLog: () => Promise<SyncPullEntry[]>, getDevices: () => Writers) =>
  async ({ kind, id }: FailedEntry): Promise<boolean> => {
    if (kind !== 'expense_tags create') return false
    const [expenseId] = id.split(':')
    const log = await readLog()
    if (crossedCharges(log, getDevices()).crossed.has(expenseId)) return true
    const entries = log.filter((entry) => entry.table_name === 'expenses')
    const payloads = entries.map(({ record_id, payload }) => ({
      ...(JSON.parse(payload) as { deletedWith?: string; source_expense_id?: string | null }),
      id: record_id,
    }))
    // The charges of a series go with its first expense.
    const firstId = payloads.find((row) => row.id === expenseId && row.source_expense_id)
    return payloads.some(
      (row) =>
        row.deletedWith !== undefined &&
        (row.id === expenseId || row.id === firstId?.source_expense_id),
    )
  }

/** Case 6. */
export async function needsCategory(db: Database, expense: EditableExpense): Promise<boolean> {
  const [category] = await db.query<{ route_id: string }>(
    'SELECT route_id FROM categories WHERE id = ?',
    [expense.category_id],
  )
  return category.route_id !== expense.route_id
}

/** Case 7. */
export const isRefusedUndo = (error: unknown): boolean =>
  error instanceof ExpenseEditError ||
  (error instanceof Error && error.message === 'FOREIGN KEY constraint failed')
