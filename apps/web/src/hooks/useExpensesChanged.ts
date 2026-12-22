import { useCallback } from 'react'
import { useSync } from '../sync/SyncContext.js'

const TABLES = ['expenses', 'tags', 'expense_tags', 'receipts']

// Call after a local change to expenses, to send it and refresh every open screen.
export function useExpensesChanged(): () => void {
  const { markPending, triggerSync, notifyLocalChange } = useSync()
  return useCallback(() => {
    markPending()
    void triggerSync()
    notifyLocalChange(TABLES)
  }, [markPending, triggerSync, notifyLocalChange])
}
