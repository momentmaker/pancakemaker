import { useState, useCallback, useRef } from 'react'
import { useDatabase } from '../db/DatabaseContext.js'
import {
  getPanelsByRoute,
  createPanel,
  updatePanel,
  logSyncEntry,
  type PanelRow,
} from '@pancakemaker/ledger/queries'
import { deleteGroup } from '@pancakemaker/ledger/group-deletes'
import { useAppState } from './useAppState.js'
import { useSync } from '../sync/SyncContext.js'

export function usePanels(routeId: string, includeArchived = false) {
  const db = useDatabase()
  const { userId } = useAppState()
  const { triggerSync, markPending, notifyLocalChange, tableVersions } = useSync()
  const panelVersion = tableVersions['panels'] ?? 0
  const [panels, setPanels] = useState<PanelRow[]>([])
  const [loading, setLoading] = useState(false)
  const queryKey = `${routeId}-${includeArchived}`
  const lastQueryKeyRef = useRef('')

  const load = useCallback(async () => {
    const isNewQuery = queryKey !== lastQueryKeyRef.current
    if (isNewQuery) setLoading(true)
    try {
      const rows = await getPanelsByRoute(db, routeId, includeArchived)
      setPanels(rows)
    } finally {
      setLoading(false)
      lastQueryKeyRef.current = queryKey
    }
  }, [db, routeId, includeArchived, queryKey, panelVersion])

  const add = useCallback(
    async (
      name: string,
      currency: string,
      sortOrder: number,
      recurrenceType: 'monthly' | 'annual' | null = null,
    ) => {
      const panel = await createPanel(db, routeId, name, currency, sortOrder, recurrenceType)
      setPanels((prev) => [...prev, panel].sort((a, b) => a.sort_order - b.sort_order))
      await logSyncEntry(
        db,
        userId,
        'panels',
        panel.id,
        'create',
        panel as unknown as Record<string, unknown>,
      )
      markPending()
      triggerSync()
      notifyLocalChange(['panels'])
      return panel
    },
    [db, routeId, userId, markPending, triggerSync, notifyLocalChange],
  )

  const update = useCallback(
    async (
      id: string,
      updates: Partial<
        Pick<PanelRow, 'name' | 'currency' | 'sort_order' | 'is_default' | 'is_archived'>
      >,
    ) => {
      const updated = await updatePanel(db, id, updates)
      if (updated) {
        setPanels((prev) =>
          prev.map((p) => (p.id === id ? updated : p)).sort((a, b) => a.sort_order - b.sort_order),
        )
        await logSyncEntry(
          db,
          userId,
          'panels',
          id,
          'update',
          updated as unknown as Record<string, unknown>,
        )
        markPending()
        triggerSync()
        notifyLocalChange(['panels'])
      }
      return updated
    },
    [db, userId, markPending, triggerSync, notifyLocalChange],
  )

  const remove = useCallback(
    async (id: string, reassignToPanelId?: string) => {
      await deleteGroup(db, userId, 'panels', id, reassignToPanelId)
      setPanels((prev) => prev.filter((p) => p.id !== id))
      markPending()
      triggerSync()
      notifyLocalChange(['panels', 'expenses'])
    },
    [db, userId, markPending, triggerSync, notifyLocalChange],
  )

  return { panels, loading, load, add, update, remove }
}
