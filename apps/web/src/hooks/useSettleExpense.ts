import {
  getEditableExpense,
  removeExpense,
  startsSeries,
} from '@pancakemaker/ledger/expense-actions'
import { tagExpense, untagExpense } from '@pancakemaker/ledger/lenses'
import type { UndoEntry } from '@pancakemaker/ledger/undo-entry'
import { useDatabase } from '../db/DatabaseContext'
import { useAppState } from './useAppState'
import { useExpenseEditor } from './useExpenseEditor'
import { useExpensesChanged } from './useExpensesChanged'
import { useUndo } from './useUndo'

interface SettleExpense {
  /** Answers an open point with a tag, which every device gets. */
  answer: (id: string, tag: string, message: string) => Promise<void>
  /** Returns whether it was removed. The first charge of a series opens in the editor instead. */
  remove: (id: string) => Promise<boolean>
}

export function useSettleExpense(): SettleExpense {
  const db = useDatabase()
  const { userId } = useAppState()
  const undo = useUndo()
  const openEditor = useExpenseEditor()
  const changed = useExpensesChanged()

  function done(entry: UndoEntry): void {
    changed()
    undo?.offerUndo({
      message: entry.message,
      undo: async () => {
        await entry.undo()
        changed()
      },
    })
  }

  return {
    answer: async (id, tag, message) => {
      await db.transaction((tx) => tagExpense(tx, userId, id, [tag]))
      done({
        message,
        undo: () => db.transaction((tx) => untagExpense(tx, userId, id, tag)),
      })
    },
    remove: async (id) => {
      const expense = await getEditableExpense(db, userId, id)
      if (!expense) return false
      if (startsSeries(expense, expense.panel_recurrence_type)) {
        openEditor?.(id)
        return false
      }
      done(await removeExpense(db, userId, expense))
      return true
    },
  }
}
