import type { Database } from './interface.js'
import { columnNames } from './column-names.js'
import { applyExpenseReview, type ExpenseReviewRecord } from './expense-reviews.js'
import { removeExpenseWithGroup } from './group-deletes.js'
import { clearOtherDefaultPanels } from './panel-changes.js'
import type { ExpenseRow } from './queries.js'
import { applySeriesRules, OUT_OF_SERIES } from './series-rules.js'
import type { SyncPullEntry } from './sync-entry.js'
import { applyGeneratedExpense } from './generated-expense.js'
import {
  applyGroupDeleteEntry,
  ensureExpenseGroups,
  getGroupIds,
  isGroupDelete,
  rememberUnknownGroups,
} from './group-delete-entries.js'

const APPLY_BATCH_SIZE = 20

export const TABLE_PRIORITY: Record<string, number> = {
  users: 0,
  routes: 1,
  categories: 2,
  panels: 3,
  tags: 4,
  recurring_templates: 5,
  expenses: 6,
  expense_tags: 7,
  expense_reviews: 8,
  receipts: 9,
}

// What the rules of a series look at.
const SERIES_TABLES = new Set(['expenses', 'expense_tags', 'expense_reviews', 'receipts'])

export function yieldToMain(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0))
}

export async function applyRemoteEntry(
  db: Database,
  entry: Pick<SyncPullEntry, 'payload' | 'table_name' | 'record_id' | 'action'>,
): Promise<void> {
  const { generated, ...payload } = JSON.parse(entry.payload) as Record<string, unknown>
  const table = entry.table_name

  if (table === 'expense_reviews') {
    await applyExpenseReview(db, {
      ...(payload as unknown as ExpenseReviewRecord),
      id: entry.record_id,
    })
    return
  }

  if (generated) {
    await applyGeneratedExpense(db, payload as unknown as ExpenseRow, generated === 'before-update')
    return
  }

  // A tag added before the first sign-in names the user its device had then.
  if (table === 'tags' && payload.user_id !== undefined) {
    const [user] = await db.query<{ id: string }>('SELECT id FROM users LIMIT 1')
    payload.user_id = user.id
  }

  if (table === 'expenses' && entry.action !== 'delete') {
    await ensureExpenseGroups(db, entry, payload)
  }

  if (entry.action === 'create') {
    const cols = columnNames(payload)
    const placeholders = cols.map(() => '?').join(', ')
    await db.execute(
      `INSERT OR REPLACE INTO ${table} (${cols.join(', ')}) VALUES (${placeholders})`,
      cols.map((k) => payload[k] as unknown),
    )
    if (table === 'panels' && payload.is_default === 1) {
      await clearOtherDefaultPanels(db, entry.record_id)
    }
  } else if (entry.action === 'update') {
    // Older versions sent some panel changes without the id.
    const { id = entry.record_id, ...rest } = payload
    const sets = columnNames(rest)
      .map((k) => `${k} = ?`)
      .join(', ')
    if (sets) {
      await db.execute(`UPDATE ${table} SET ${sets} WHERE id = ?`, [...Object.values(rest), id])
    }
    if (table === 'panels' && rest.is_default === 1) {
      await clearOtherDefaultPanels(db, entry.record_id)
    }
  } else if (entry.action === 'delete') {
    if (table === 'expenses' && typeof payload.deletedWith === 'string') {
      await removeExpenseWithGroup(db, entry.record_id, payload.deletedWith)
    } else if (table === 'expenses') {
      // Undo matches on these timestamps, and a device gets its own delete back.
      await db.execute(
        `UPDATE expenses SET deleted_at = ?, updated_at = ?
         WHERE id = ? AND (deleted_at IS NULL OR deleted_at = ?)`,
        [new Date().toISOString(), new Date().toISOString(), entry.record_id, OUT_OF_SERIES],
      )
    } else if (table === 'expense_tags') {
      // Tag links have a composite key and no id column.
      await db.execute('DELETE FROM expense_tags WHERE expense_id = ? AND tag_id = ?', [
        payload.expense_id,
        payload.tag_id,
      ])
    } else {
      await db.execute(`DELETE FROM ${table} WHERE id = ?`, [entry.record_id])
    }
  }
}

// Parents come before the rows that need them. Deleting a category or panel also changes
// its expenses, so it waits for the expense entries logged before it. Only a parent
// created again after its own delete waits for that delete.
function inApplyOrder(entries: SyncPullEntry[], knownGroups: Set<string>): SyncPullEntry[] {
  let deletes = 0
  const roundAfterDelete = new Map<string, number>()
  const seen = new Set(knownGroups)
  return entries
    .map((entry) => {
      const priority = TABLE_PRIORITY[entry.table_name] ?? 99
      if (isGroupDelete(entry)) {
        const round = deletes++
        if (seen.has(entry.record_id)) roundAfterDelete.set(entry.record_id, deletes)
        return { entry, round, priority: Infinity }
      }
      const isParent = priority < TABLE_PRIORITY.expenses
      if (isParent) seen.add(entry.record_id)
      const round = isParent ? (roundAfterDelete.get(entry.record_id) ?? 0) : deletes
      return { entry, round, priority }
    })
    .sort((a, b) => a.round - b.round || a.priority - b.priority)
    .map(({ entry }) => entry)
}

// The rules of a series count while its first charge is in a recurring panel. A device that gets
// everything at once has to apply them before the series moves, like the others.
async function canLeaveRecurringPanel(db: Database, entry: SyncPullEntry): Promise<boolean> {
  if (entry.table_name === 'panels') return entry.action === 'delete'
  if (entry.table_name !== 'expenses' || entry.action !== 'update') return false
  const { panel_id } = JSON.parse(entry.payload) as Partial<ExpenseRow>
  if (panel_id === undefined) return false
  const moved = await db.query(
    `SELECT 1 FROM expenses first WHERE first.id = ? AND first.panel_id != ?
       AND EXISTS (SELECT 1 FROM expenses WHERE source_expense_id = first.id)`,
    [entry.record_id, panel_id],
  )
  return moved.length > 0
}

/** Entries that can't be applied are skipped, and added to `failed`. */
export async function applyEntries(
  db: Database,
  entries: SyncPullEntry[],
  appliedTables: Set<string>,
  failed: SyncPullEntry[] = [],
): Promise<number> {
  const knownGroups = await getGroupIds(db)
  await rememberUnknownGroups(db, entries, knownGroups)
  const sorted = inApplyOrder(entries, knownGroups)
  const followSeriesRules = async (): Promise<void> => {
    if ((await applySeriesRules(db)) > 0) appliedTables.add('expenses')
  }

  let applied = 0
  for (let i = 0; i < sorted.length; i += APPLY_BATCH_SIZE) {
    const batch = sorted.slice(i, i + APPLY_BATCH_SIZE)
    for (const entry of batch) {
      try {
        if (await canLeaveRecurringPanel(db, entry)) await followSeriesRules()
        if (isGroupDelete(entry)) {
          await applyGroupDeleteEntry(db, entry)
          appliedTables.add('expenses')
        } else {
          await applyRemoteEntry(db, entry)
        }
        applied++
        appliedTables.add(entry.table_name)
      } catch (err) {
        failed.push(entry)
        console.log(
          '[sync] apply failed: table=%s action=%s id=%s',
          entry.table_name,
          entry.action,
          entry.record_id,
          // A JSON syntax error quotes the payload, which can hold what someone wrote.
          err instanceof SyntaxError ? err.name : err,
        )
      }
    }
    if (i + APPLY_BATCH_SIZE < sorted.length) await yieldToMain()
  }
  if (sorted.some((entry) => SERIES_TABLES.has(entry.table_name))) await followSeriesRules()
  return applied
}
