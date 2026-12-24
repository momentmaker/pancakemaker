import type { Database } from './interface.js'
import { columnNames } from './column-names.js'
import {
  getPanelsByRoute,
  logSyncEntry,
  softDeleteExpense,
  type ExpenseRow,
  type PanelRow,
} from './queries.js'
import { removeReceiptsIn } from './receipts.js'
import { pickDefaultPanel } from './default-panel.js'
import { OUT_OF_SERIES } from './series-rules.js'

// Categories and panels are the two groups every expense belongs to.
export const GROUPS = {
  categories: { column: 'category_id', targetKey: 'reassignToCategoryId' },
  panels: { column: 'panel_id', targetKey: 'reassignToPanelId' },
} as const

export type GroupTable = keyof typeof GROUPS
type Row = Record<string, unknown>

type DeletedPanel = Pick<PanelRow, 'id' | 'route_id' | 'currency'>

export async function getPanelForMovedExpenses(
  db: Database,
  panel: DeletedPanel,
): Promise<PanelRow | undefined> {
  const others = (await getPanelsByRoute(db, panel.route_id)).filter((p) => p.id !== panel.id)
  return pickDefaultPanel(others, panel.route_id, panel.currency)
}

// Older versions chose the panel this way and never sent the choice, so it can't change here:
// every device has to find the same one again.
export async function getPanelForKeptExpenses(
  db: Database,
  panel: DeletedPanel,
): Promise<PanelRow | undefined> {
  const others = (await getPanelsByRoute(db, panel.route_id, true)).filter((p) => p.id !== panel.id)
  return others.find((p) => p.is_default === 1) ?? others[0]
}

async function getGroup(db: Database, table: GroupTable, id: string): Promise<Row | undefined> {
  const [group] = await db.query<Row>(`SELECT * FROM ${table} WHERE id = ?`, [id])
  return group
}

export async function rememberDeletedGroup(
  db: Database,
  table: GroupTable,
  group: Row,
): Promise<void> {
  await db.execute(
    'INSERT OR REPLACE INTO deleted_groups (id, table_name, data) VALUES (?, ?, ?)',
    [group.id, table, JSON.stringify(group)],
  )
}

export async function ensureGroupExists(
  db: Database,
  table: GroupTable,
  id: string,
): Promise<void> {
  if (await getGroup(db, table, id)) return
  const [deleted] = await db.query<{ data: string }>(
    'SELECT data FROM deleted_groups WHERE id = ? AND table_name = ?',
    [id, table],
  )
  if (!deleted) return
  const group = JSON.parse(deleted.data) as Row
  const columns = columnNames(group)
  await db.execute(
    `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
    Object.values(group),
  )
}

type Place = Pick<ExpenseRow, 'category_id' | 'panel_id'>

async function moveTo(db: Database, id: string, place: Place): Promise<void> {
  await db.execute('UPDATE expenses SET category_id = ?, panel_id = ? WHERE id = ?', [
    place.category_id,
    place.panel_id,
    id,
  ])
}

/** The place of the first expense of its series, for an occurrence whose series continues. */
async function placeOutsideGroup(
  db: Database,
  id: string,
  groupId: string,
): Promise<(Place & { is_hidden: number }) | undefined> {
  const [place] = await db.query<Place & { is_hidden: number }>(
    `SELECT original.category_id, original.panel_id,
            occurrence.deleted_at IS '${OUT_OF_SERIES}' AS is_hidden
     FROM expenses occurrence JOIN expenses original ON original.id = occurrence.source_expense_id
     WHERE occurrence.id = ? AND original.category_id != ? AND original.panel_id != ?`,
    [id, groupId, groupId],
  )
  return place
}

// The generator skips a date that has a deleted occurrence, so one whose series continues
// outside the group is kept as deleted, next to the first expense of its series.
async function skipOccurrence(db: Database, id: string, groupId: string): Promise<boolean> {
  const place = await placeOutsideGroup(db, id, groupId)
  if (!place) return false
  await softDeleteExpense(db, id)
  await moveTo(db, id, place)
  return true
}

// The person doesn't see an occurrence that its series has no place for, so they don't remove it
// with the group. Another device may not have hidden it yet, so that one only gets its new place.
async function keepHidden(
  tx: Database,
  userId: string,
  id: string,
  groupId: string,
): Promise<boolean> {
  const place = await placeOutsideGroup(tx, id, groupId)
  if (!place?.is_hidden) return false
  const { category_id, panel_id } = place
  await moveTo(tx, id, place)
  await logSyncEntry(tx, userId, 'expenses', id, 'update', { id, category_id, panel_id })
  return true
}

// Deleting a group can't be undone, so its expenses are removed for good, and a change
// made elsewhere before the delete arrived can't bring one back. Each device generates its
// own occurrences of a series, so those in the group go with the first expense.
export async function removeExpenseWithGroup(
  db: Database,
  id: string,
  groupId: string,
): Promise<void> {
  if (await skipOccurrence(db, id, groupId)) return
  const removed = `SELECT id FROM expenses
    WHERE source_expense_id = ? AND (category_id = ? OR panel_id = ? OR deleted_at IS NOT NULL
      OR date > (SELECT recurrence_end_date FROM expenses WHERE id = ?))`
  const params = [id, groupId, groupId, id]
  await db.execute(`DELETE FROM expense_tags WHERE expense_id IN (${removed})`, params)
  await db.execute(`DELETE FROM expenses WHERE id IN (${removed})`, params)

  const [occurrence] = await db.query<Place>(
    'SELECT category_id, panel_id FROM expenses WHERE source_expense_id = ? ORDER BY id LIMIT 1',
    [id],
  )
  if (occurrence) {
    // Occurrences kept in another group still need the first expense of their series.
    await softDeleteExpense(db, id)
    await moveTo(db, id, occurrence)
    return
  }
  await db.execute('DELETE FROM expense_tags WHERE expense_id = ?', [id])
  await db.execute('DELETE FROM expenses WHERE id = ?', [id])
}

// Every device runs this for the same delete, after the entries for each expense. One the
// deleting device never had moves with the others, or else keeps the group in place.
export async function applyGroupDelete(
  db: Database,
  table: GroupTable,
  id: string,
  targetId: string | null,
): Promise<void> {
  const group = await getGroup(db, table, id)
  if (!group) return
  const { column } = GROUPS[table]
  const isInUse = async (): Promise<boolean> =>
    (await db.query(`SELECT id FROM expenses WHERE ${column} = ? LIMIT 1`, [id])).length > 0

  if (targetId && (await isInUse())) {
    await ensureGroupExists(db, table, targetId)
    await db.execute(`UPDATE expenses SET ${column} = ? WHERE ${column} = ?`, [targetId, id])
    await db.execute(`UPDATE recurring_templates SET ${column} = ? WHERE ${column} = ?`, [
      targetId,
      id,
    ])
  }
  if (await isInUse()) return
  await db.execute(`DELETE FROM recurring_templates WHERE ${column} = ?`, [id])
  await rememberDeletedGroup(db, table, group)
  await db.execute(`DELETE FROM ${table} WHERE id = ?`, [id])
}

export async function deleteGroup(
  db: Database,
  userId: string,
  table: GroupTable,
  id: string,
  targetId: string | null = null,
): Promise<void> {
  const { column, targetKey } = GROUPS[table]
  await db.transaction(async (tx) => {
    const group = await getGroup(tx, table, id)
    if (!group) return
    if (!targetId) await removeReceiptsIn(tx, userId, column, id)
    const expenses = await tx.query<{ id: string }>(
      `SELECT id FROM expenses WHERE ${column} = ? ORDER BY source_expense_id IS NULL, id`,
      [id],
    )
    for (const expense of expenses) {
      if (targetId) {
        await logSyncEntry(tx, userId, 'expenses', expense.id, 'update', {
          id: expense.id,
          [column]: targetId,
        })
      } else if (!(await keepHidden(tx, userId, expense.id, id))) {
        await removeExpenseWithGroup(tx, expense.id, id)
        await logSyncEntry(tx, userId, 'expenses', expense.id, 'delete', {
          id: expense.id,
          deletedWith: id,
        })
      }
    }
    await applyGroupDelete(tx, table, id, targetId)
    await logSyncEntry(tx, userId, table, id, 'delete', { id, [targetKey]: targetId, group })
  })
}
