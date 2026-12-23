import type { Database } from './interface.js'
import {
  applyGroupDelete,
  ensureGroupExists,
  getPanelForKeptExpenses,
  GROUPS,
  rememberDeletedGroup,
  removeExpenseWithGroup,
  type GroupTable,
} from './group-deletes.js'
import type { PanelRow } from './queries.js'
import type { SyncPullEntry } from './sync-entry.js'

type Payload = Record<string, unknown>
type GroupDeleteEntry = SyncPullEntry & { table_name: GroupTable }

export function isGroupDelete(entry: SyncPullEntry): entry is GroupDeleteEntry {
  return entry.action === 'delete' && entry.table_name in GROUPS
}

export async function getGroupIds(db: Database): Promise<Set<string>> {
  const rows = await db.query<{ id: string }>(
    'SELECT id FROM categories UNION ALL SELECT id FROM panels',
  )
  return new Set(rows.map((row) => row.id))
}

// A group deleted before the first sign-in was never sent as a create, but the expenses
// logged while it existed still name it.
export async function rememberUnknownGroups(
  db: Database,
  entries: SyncPullEntry[],
  known: Set<string>,
): Promise<void> {
  for (const entry of entries) {
    if (!isGroupDelete(entry) || known.has(entry.record_id)) continue
    const group = readPayload(entry)?.group as Payload | undefined
    if (group) await rememberDeletedGroup(db, entry.table_name, group)
  }
}

// An unreadable payload is left for applying its entry, which skips and reports it.
function readPayload(entry: SyncPullEntry): Payload | null {
  try {
    return JSON.parse(entry.payload) as Payload | null
  } catch (error) {
    if (error instanceof SyntaxError) return null
    throw error
  }
}

export async function ensureExpenseGroups(
  db: Database,
  entry: Pick<SyncPullEntry, 'action' | 'record_id'>,
  payload: Payload,
): Promise<void> {
  if (entry.action === 'update') {
    const [expense] = await db.query('SELECT id FROM expenses WHERE id = ?', [entry.record_id])
    if (!expense) return
  }
  for (const table of Object.keys(GROUPS) as GroupTable[]) {
    const id = payload[GROUPS[table].column]
    if (typeof id === 'string') await ensureGroupExists(db, table, id)
  }
}

export async function applyGroupDeleteEntry(db: Database, entry: GroupDeleteEntry): Promise<void> {
  const { table_name: table, record_id: id } = entry
  const payload = JSON.parse(entry.payload) as Payload
  const target = payload[GROUPS[table].targetKey] as string | null | undefined
  await db.transaction(async (tx) => {
    if (target !== undefined) {
      await applyGroupDelete(tx, table, id, target)
      return
    }
    // Older versions sent no entry for each expense. A category without a target was
    // deleted with its expenses, but a panel was logged the same way for both choices, so
    // its expenses are kept unless the device that deleted it worked out they were deleted.
    if (table === 'panels' && !payload.expensesDeleted) {
      const [panel] = await tx.query<PanelRow>('SELECT * FROM panels WHERE id = ?', [id])
      if (!panel) return
      const keptIn = await getPanelForKeptExpenses(tx, panel)
      if (keptIn) {
        await applyGroupDelete(tx, table, id, keptIn.id)
        return
      }
    }
    const expenses = await tx.query<{ id: string }>(
      `SELECT id FROM expenses WHERE ${GROUPS[table].column} = ? AND created_at <= ?
       ORDER BY source_expense_id IS NULL, id`,
      [id, entry.local_timestamp],
    )
    for (const expense of expenses) await removeExpenseWithGroup(tx, expense.id, id)
    await applyGroupDelete(tx, table, id, null)
  })
}
