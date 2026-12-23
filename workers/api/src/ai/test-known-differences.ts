import { GROUPS, type GroupTable } from '@pancakemaker/ledger/group-deletes'
import type { Database, DatabaseRow } from '@pancakemaker/ledger/interface'
import type { SyncPullEntry } from '@pancakemaker/ledger/sync-entry'

// Devices can end up with different rows in these cases, also without an AI. The random test
// leaves them out, and nothing else.
//
// 1. A series is stopped, or the stop is undone, while another device adds or changes its
//    charges. A charge can then stay on one device only.
// 2. A category or panel with charges of a series is deleted while another device adds, changes
//    or moves charges of that series. A charge can then stay on one device only.
//    For 1 and 2, every device syncs right before and after.
// 3. A deleted category comes back, because another device had put an expense in it, and is also
//    renamed. It can keep its old name on some devices.
// 4. A deleted category or panel can stay behind on one device, without any expenses.

/** Case 2: whether this category or panel has charges of a series on one of the devices. */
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

/** Cases 3 and 4: only the names and the empty ones of what was deleted at some point. */
export function withoutKnownDifferences(tables: Tables, log: SyncPullEntry[]): Tables {
  const compared = { ...tables }
  for (const [table, { column }] of Object.entries(GROUPS)) {
    const deletedOnce = new Set<unknown>(
      log
        .filter((entry) => entry.table_name === table && entry.action === 'delete')
        .map((entry) => entry.record_id),
    )
    const inUse = new Set(tables.expenses.map((expense) => expense[column]))
    compared[table] = tables[table]
      .filter(({ id }) => !deletedOnce.has(id) || inUse.has(id))
      .map((row) => (deletedOnce.has(row.id) ? { ...row, name: '', updated_at: '' } : row))
  }
  return compared
}
