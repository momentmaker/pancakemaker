import { useState, useCallback, useRef } from 'react'
import { useDatabase } from '../db/DatabaseContext.js'
import {
  getExpensesByPanel,
  getExpensesByCategory,
  updateExpense,
  softDeleteExpense,
  restoreExpense,
  logSyncEntry,
  type ExpenseRow,
  type ReviewedExpense,
  type CreateExpenseInput,
} from '@pancakemaker/ledger/queries'
import {
  stopRecurringFrom,
  undoStopRecurring as undoStopRecurringInDb,
  type StopRecurringResult,
} from '@pancakemaker/ledger/recurring-generator'
import { tagExpense, untagExpense, getTagsForExpenses } from '@pancakemaker/ledger/lenses'
import {
  removeReceiptsWithExpenses,
  restoreReceiptsWithExpenses,
} from '@pancakemaker/ledger/receipts'
import { saveNewExpense, type NewExpenseInput } from '@pancakemaker/ledger/save-expense'
import { splitTags } from '@pancakemaker/ledger/capture'
import { useAppState } from './useAppState.js'
import { useExpensesChanged } from './useExpensesChanged.js'
import { useSync } from '../sync/SyncContext.js'

export interface UseExpensesParams {
  panelId?: string
  categoryId?: string
  month?: string
}

export function useExpenses(params: UseExpensesParams | string) {
  const normalized: UseExpensesParams = typeof params === 'string' ? { panelId: params } : params

  const db = useDatabase()
  const { userId } = useAppState()
  const { tableVersions } = useSync()
  const changed = useExpensesChanged()
  const expenseVersion = (tableVersions['expenses'] ?? 0) + (tableVersions['expense_reviews'] ?? 0)
  const [expenses, setExpenses] = useState<ReviewedExpense[]>([])
  const [tagsByExpense, setTagsByExpense] = useState<Map<string, string[]>>(new Map())
  const [loading, setLoading] = useState(false)
  const queryKey = `${normalized.panelId}-${normalized.categoryId}-${normalized.month}`
  const lastQueryKeyRef = useRef('')
  const activeQuery = useRef(queryKey)
  const loadSequence = useRef(0)
  activeQuery.current = queryKey

  // Clear stale rows the instant the query changes (category/panel/month) so
  // consumers — notably the keyboard cursor via useExpenseListCursor — never
  // register the previous query's expense ids while the reload is in flight.
  // Without this, a cross-view cursor jump's pending target is consumed and
  // expired against the old list before the new rows arrive.
  const [seenQueryKey, setSeenQueryKey] = useState(queryKey)
  if (queryKey !== seenQueryKey) {
    setSeenQueryKey(queryKey)
    setExpenses([])
  }

  const load = useCallback(async () => {
    const sequence = ++loadSequence.current
    const current = () => sequence === loadSequence.current && queryKey === activeQuery.current
    const isNewQuery = queryKey !== lastQueryKeyRef.current
    if (isNewQuery) setLoading(true)
    try {
      let rows: ReviewedExpense[]
      if (normalized.categoryId) {
        rows = await getExpensesByCategory(db, normalized.categoryId, normalized.month)
      } else if (normalized.panelId) {
        rows = await getExpensesByPanel(db, normalized.panelId, normalized.month)
      } else {
        rows = []
      }
      if (!current()) return
      setExpenses(rows)
      const tags = await getTagsForExpenses(
        db,
        rows.map((row) => row.id),
      )
      if (current()) setTagsByExpense(tags)
    } finally {
      if (current()) {
        setLoading(false)
        lastQueryKeyRef.current = queryKey
      }
    }
  }, [db, normalized.panelId, normalized.categoryId, normalized.month, queryKey, expenseVersion])

  // `+tags` typed into a note become tags; the stored note keeps the rest.
  const refreshTags = useCallback(
    async (expenseId: string) => {
      const fresh = await getTagsForExpenses(db, [expenseId])
      setTagsByExpense((prev) => new Map(prev).set(expenseId, fresh.get(expenseId) ?? []))
    },
    [db],
  )

  const applyTags = useCallback(
    async (expenseId: string, tags: string[]) => {
      if (tags.length === 0) return
      await tagExpense(db, userId, expenseId, tags)
      await refreshTags(expenseId)
    },
    [db, userId, refreshTags],
  )

  const addTags = useCallback(
    async (expenseId: string, tags: string[]) => {
      await applyTags(expenseId, tags)
      changed()
    },
    [applyTags, changed],
  )

  const removeTag = useCallback(
    async (expenseId: string, tag: string) => {
      await untagExpense(db, userId, expenseId, tag)
      await refreshTags(expenseId)
      changed()
    },
    [db, userId, refreshTags, changed],
  )

  const add = useCallback(
    async (input: NewExpenseInput) => {
      const expense = await saveNewExpense(db, userId, input)
      if (!normalized.month || expense.date.startsWith(normalized.month)) {
        setExpenses((prev) => [expense, ...prev])
      }
      const fresh = await getTagsForExpenses(db, [expense.id])
      if (fresh.has(expense.id)) {
        setTagsByExpense((prev) => new Map(prev).set(expense.id, fresh.get(expense.id)!))
      }
      changed()
      return expense
    },
    [db, userId, normalized.month, changed],
  )

  const update = useCallback(
    async (id: string, rawUpdates: Partial<CreateExpenseInput>) => {
      let updates = rawUpdates
      let tags: string[] = []
      if (rawUpdates.description !== undefined) {
        const split = splitTags(rawUpdates.description)
        tags = split.tags
        updates = { ...rawUpdates, description: split.text || undefined }
      }
      const updated = await updateExpense(db, id, updates)
      await applyTags(id, tags)
      if (updated) {
        setExpenses((prev) => prev.map((e) => (e.id === id ? { ...e, ...updated } : e)))
        await logSyncEntry(
          db,
          userId,
          'expenses',
          id,
          'update',
          updated as unknown as Record<string, unknown>,
        )
        changed()
      }
      return updated
    },
    [db, userId, changed, applyTags],
  )

  const remove = useCallback(
    async (id: string) => {
      await db.transaction(async (tx) => {
        const [expense] = await tx.query<Pick<ExpenseRow, 'deleted_at'>>(
          'SELECT deleted_at FROM expenses WHERE id = ?',
          [id],
        )
        if (expense?.deleted_at) return
        await softDeleteExpense(tx, id)
        await removeReceiptsWithExpenses(tx, userId, [id])
        await logSyncEntry(tx, userId, 'expenses', id, 'delete', { id })
      })
      setExpenses((prev) => prev.filter((e) => e.id !== id))
      changed()
    },
    [db, userId, changed],
  )

  const restore = useCallback(
    async (id: string) => {
      let restored: ExpenseRow | null = null
      await db.transaction(async (tx) => {
        const [removed] = await tx.query<Pick<ExpenseRow, 'deleted_at'>>(
          'SELECT deleted_at FROM expenses WHERE id = ?',
          [id],
        )
        restored = await restoreExpense(tx, id)
        if (!restored) return
        await restoreReceiptsWithExpenses(tx, userId, [id], removed.deleted_at)
        await logSyncEntry(tx, userId, 'expenses', id, 'update', {
          id,
          deleted_at: null,
          updated_at: restored.updated_at,
        })
      })
      if (!restored) return
      changed()
      await load()
    },
    [db, userId, changed, load],
  )

  const stopRecurring = useCallback(
    async (copy: ExpenseRow): Promise<StopRecurringResult> => {
      let stopped!: StopRecurringResult
      await db.transaction(async (tx) => {
        stopped = await stopRecurringFrom(tx, copy)
        const { original, deletedIds } = stopped
        await removeReceiptsWithExpenses(tx, userId, deletedIds)
        await logSyncEntry(tx, userId, 'expenses', original.id, 'update', {
          id: original.id,
          recurrence_end_date: original.recurrence_end_date,
          updated_at: original.updated_at,
        })
        for (const id of deletedIds) {
          await logSyncEntry(tx, userId, 'expenses', id, 'delete', { id })
        }
      })
      const deleted = new Set(stopped.deletedIds)
      setExpenses((prev) => prev.filter((e) => !deleted.has(e.id)))
      changed()
      return stopped
    },
    [db, userId, changed],
  )

  const undoStopRecurring = useCallback(
    async (stopped: StopRecurringResult) => {
      await db.transaction(async (tx) => {
        const { original, restoredIds } = await undoStopRecurringInDb(tx, stopped)
        await restoreReceiptsWithExpenses(tx, userId, restoredIds, stopped.original.updated_at)
        await logSyncEntry(tx, userId, 'expenses', original.id, 'update', {
          id: original.id,
          recurrence_end_date: original.recurrence_end_date,
          updated_at: original.updated_at,
        })
        for (const id of restoredIds) {
          await logSyncEntry(tx, userId, 'expenses', id, 'update', {
            id,
            deleted_at: null,
            updated_at: original.updated_at,
          })
        }
      })
      changed()
      await load()
    },
    [db, userId, changed, load],
  )

  return {
    expenses,
    tagsByExpense,
    loading,
    load,
    add,
    update,
    remove,
    restore,
    stopRecurring,
    undoStopRecurring,
    addTags,
    removeTag,
  }
}
