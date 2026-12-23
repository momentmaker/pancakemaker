import { useCallback } from 'react'
import { useDatabase } from '../db/DatabaseContext.js'
import { duplicateExpense, getEditableExpense } from '@pancakemaker/ledger/expense-actions'
import { getPanelsByRoute, type ExpenseRow, type PanelRow } from '@pancakemaker/ledger/queries'
import type { NewExpenseInput } from '@pancakemaker/ledger/save-expense'
import { pickDefaultPanel } from '@pancakemaker/ledger/default-panel'
import { addedMessage } from '@pancakemaker/ledger/undo-messages'
import { useAppState } from './useAppState.js'
import { useExpensesChanged } from './useExpensesChanged.js'
import { useUndo } from './useUndo.js'

interface AddExpenseOptions {
  month: string
  add: (input: NewExpenseInput) => Promise<ExpenseRow>
  remove: (id: string) => Promise<void>
}

interface AddExpense {
  handleAdd: (input: NewExpenseInput) => Promise<void>
  handleDuplicate: (expense: ExpenseRow) => Promise<void>
}

// Adding to a page that shows one month. An expense outside it would be saved without a sign.
export function useAddExpense({ month, add, remove }: AddExpenseOptions): AddExpense {
  const db = useDatabase()
  const { userId } = useAppState()
  const changed = useExpensesChanged()
  const undo = useUndo()

  const handleAdd = useCallback(
    async (input: NewExpenseInput) => {
      const added = await add(input)
      if (added.date.startsWith(month)) return
      undo?.offerUndo({ message: addedMessage(added), undo: () => remove(added.id) })
    },
    [add, remove, month, undo],
  )

  const handleDuplicate = useCallback(
    async (expense: ExpenseRow) => {
      const original = await getEditableExpense(db, userId, expense.id)
      if (!original) return
      const panels = await getPanelsByRoute(db, original.route_id)
      const canTake = (panel?: PanelRow): panel is PanelRow =>
        panel !== undefined && !panel.recurrence_type && panel.currency === expense.currency
      const panel = [
        panels.find((p) => p.id === expense.panel_id),
        pickDefaultPanel(panels, original.route_id, expense.currency),
      ].find(canTake)
      if (!panel) {
        undo?.offerUndo({ message: `Create a one-time panel in ${expense.currency} first.` })
        return
      }
      const duplicated = await duplicateExpense(db, userId, original, panel.id)
      changed()
      undo?.offerUndo({
        message: duplicated.message,
        undo: async () => {
          await duplicated.undo()
          changed()
        },
      })
    },
    [db, userId, undo, changed],
  )

  return { handleAdd, handleDuplicate }
}
