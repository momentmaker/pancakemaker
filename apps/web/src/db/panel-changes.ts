import type { Database } from './interface.js'
import { logSyncEntry, updatePanel, type PanelRow } from './queries.js'

export type PanelChanges = Partial<Pick<PanelRow, 'name' | 'is_default' | 'is_archived'>>

export async function clearOtherDefaultPanels(db: Database, panelId: string): Promise<void> {
  await db.execute(
    `UPDATE panels SET is_default = 0
     WHERE is_default = 1 AND id != ? AND route_id = (SELECT route_id FROM panels WHERE id = ?)`,
    [panelId, panelId],
  )
}

export async function changePanel(
  db: Database,
  userId: string,
  id: string,
  changes: PanelChanges,
): Promise<PanelRow | null> {
  let updated: PanelRow | null = null
  await db.transaction(async (tx) => {
    updated = await updatePanel(tx, id, changes)
    if (!updated) return
    if (changes.is_default === 1) await clearOtherDefaultPanels(tx, id)
    await logSyncEntry(tx, userId, 'panels', id, 'update', {
      id,
      ...changes,
      updated_at: updated.updated_at,
    })
  })
  return updated
}
