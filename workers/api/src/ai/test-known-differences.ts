import { ExpenseEditError, type EditableExpense } from '@pancakemaker/ledger/expense-actions'
import { GROUPS, type GroupTable } from '@pancakemaker/ledger/group-deletes'
import type { Database, DatabaseRow } from '@pancakemaker/ledger/interface'
import type { SyncPullEntry } from '@pancakemaker/ledger/sync-entry'
import type { FailedEntry } from './test-device.js'

// What the released app does, also without an AI, and the random test therefore leaves out.
// Nothing else is left out.
//
// Devices can end up with different rows in these cases:
//
// 1. A series is stopped, or the stop is undone, while another device adds or changes its
//    charges. A charge can then stay on one device only.
// 2. A category or panel with charges of a series is deleted while another device adds, changes
//    or moves charges of that series. A charge can then stay on one device only.
//    For 1 and 2, every device syncs right before and after.
// 3. A deleted category comes back, because another device had put an expense in it, and is also
//    renamed or recolored. It can keep its old name or color on some devices.
// 4. A deleted category or panel can stay behind on one device, without any expenses.
//
// These are refused or skipped, with the same rows everywhere:
//
// 5. A tag can come after its expense went for good with a category or panel.
// 6. Moved to the other route on one device, an expense can get a category of its old route when
//    another device deletes the category it had. The app then asks for a category first.
// 7. Undo of a change fails when the expense changed on another device, or when its old category
//    or panel was deleted there.

/**
 * Case 2: whether this category or panel has charges of a series on one of the devices. One that
 * is always online has those that the others only get, and copy, at their next sync.
 */
export async function hasSeries(
  devices: { db: Database }[],
  table: GroupTable,
  id: string,
): Promise<boolean> {
  const found = await Promise.all(
    devices.map(({ db }) =>
      db.query(
        `SELECT 1 FROM expenses e JOIN panels p ON p.id = e.panel_id
         WHERE e.${GROUPS[table].column} = ? AND p.recurrence_type IS NOT NULL LIMIT 1`,
        [id],
      ),
    ),
  )
  return found.some((rows) => rows.length > 0)
}

type Tables = Record<string, DatabaseRow[]>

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
  (readLog: () => Promise<SyncPullEntry[]>) =>
  async ({ kind, id }: FailedEntry): Promise<boolean> => {
    if (kind !== 'expense_tags create') return false
    const [expenseId] = id.split(':')
    const entries = (await readLog()).filter((entry) => entry.table_name === 'expenses')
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
