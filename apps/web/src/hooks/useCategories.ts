import { useState, useCallback, useRef } from 'react'
import { useDatabase } from '../db/DatabaseContext.js'
import {
  getCategoriesByRoute,
  createCategory,
  updateCategory,
  logSyncEntry,
  type CategoryRow,
} from '@pancakemaker/ledger/queries'
import { deleteGroup } from '@pancakemaker/ledger/group-deletes'
import { useAppState } from './useAppState.js'
import { useSync } from '../sync/SyncContext.js'

export function useCategories(routeId: string) {
  const db = useDatabase()
  const { userId } = useAppState()
  const { triggerSync, markPending, notifyLocalChange, tableVersions } = useSync()
  const categoryVersion = tableVersions['categories'] ?? 0
  const [categories, setCategories] = useState<CategoryRow[]>([])
  const [loading, setLoading] = useState(false)
  const lastRouteRef = useRef('')

  const load = useCallback(async () => {
    const isNewRoute = routeId !== lastRouteRef.current
    if (isNewRoute) setLoading(true)
    try {
      const rows = await getCategoriesByRoute(db, routeId)
      setCategories(rows)
    } finally {
      setLoading(false)
      lastRouteRef.current = routeId
    }
  }, [db, routeId, categoryVersion])

  const add = useCallback(
    async (name: string, color: string, sortOrder: number) => {
      const category = await createCategory(db, routeId, name, color, sortOrder)
      setCategories((prev) => [...prev, category].sort((a, b) => a.sort_order - b.sort_order))
      await logSyncEntry(
        db,
        userId,
        'categories',
        category.id,
        'create',
        category as unknown as Record<string, unknown>,
      )
      markPending()
      triggerSync()
      notifyLocalChange(['categories'])
      return category
    },
    [db, routeId, userId, markPending, triggerSync, notifyLocalChange],
  )

  const update = useCallback(
    async (id: string, updates: Partial<Pick<CategoryRow, 'name' | 'color' | 'sort_order'>>) => {
      const updated = await updateCategory(db, id, updates)
      if (updated) {
        setCategories((prev) =>
          prev.map((c) => (c.id === id ? updated : c)).sort((a, b) => a.sort_order - b.sort_order),
        )
        await logSyncEntry(
          db,
          userId,
          'categories',
          id,
          'update',
          updated as unknown as Record<string, unknown>,
        )
        markPending()
        triggerSync()
        notifyLocalChange(['categories'])
      }
      return updated
    },
    [db, userId, markPending, triggerSync, notifyLocalChange],
  )

  const remove = useCallback(
    async (id: string, reassignToCategoryId?: string) => {
      await deleteGroup(db, userId, 'categories', id, reassignToCategoryId)
      setCategories((prev) => prev.filter((c) => c.id !== id))
      markPending()
      triggerSync()
      notifyLocalChange(['categories', 'expenses'])
    },
    [db, userId, markPending, triggerSync, notifyLocalChange],
  )

  return { categories, loading, load, add, update, remove }
}
