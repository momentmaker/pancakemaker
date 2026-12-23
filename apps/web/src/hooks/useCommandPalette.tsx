import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAppState } from './useAppState'
import { useDatabase } from '../db/DatabaseContext'
import { useSync } from '../sync/SyncContext'
import { useCapture } from './useCapture'
import { useKeyboardCursor } from './useKeyboardCursor'
import { useReceiptCapture } from './useReceiptCapture'
import { useCommandIndex, type CommandActions } from './useCommandIndex'
import { exportData } from '../lib/export'
import { searchExpenses } from '@pancakemaker/ledger/queries'
import { formatCurrency } from '@pancakemaker/ledger/format'
import type { CommandItem } from '../lib/command-palette/types'
import { CommandPalette } from '../components/CommandPalette'
import { KeyboardCheatsheet } from '../components/KeyboardCheatsheet'

export interface CommandPaletteContextValue {
  openPalette: () => void
  openCheatsheet: () => void
}

// Exported so tests can provide a stub value (e.g. for the Cmd-K hook) without
// the full provider.
export const CommandPaletteContext = createContext<CommandPaletteContextValue | null>(null)

export function CommandPaletteProvider({ children }: { children: ReactNode }) {
  const navigate = useNavigate()
  const { userId } = useAppState()
  const db = useDatabase()
  const { forceSync } = useSync()
  const capture = useCapture()
  const cursor = useKeyboardCursor()

  const [paletteOpen, setPaletteOpen] = useState(false)
  const [cheatsheetOpen, setCheatsheetOpen] = useState(false)

  const openPalette = useCallback(() => setPaletteOpen(true), [])
  const openCheatsheet = useCallback(() => setCheatsheetOpen(true), [])

  // Depend on the stable openQuickAdd / requestFocus callbacks, not the whole
  // capture / cursor context values — those change identity on unrelated state
  // (e.g. every cursor move), which would otherwise rebuild the entire index.
  const openQuickAdd = capture?.openQuickAdd
  const requestFocus = cursor?.requestFocus
  const addReceipt = useReceiptCapture()?.addReceipt

  const actions = useMemo<CommandActions>(
    () => ({
      navigate: (to, options) => navigate(to, options),
      openQuickAdd: () => openQuickAdd?.(),
      addReceipt,
      openCheatsheet,
      syncNow: () => {
        forceSync().catch((err) => console.error('Sync failed', err))
      },
      focusExpense: (id) => requestFocus?.(id),
      exportCsv: () => {
        exportData(db, userId, 'csv').catch((err) => console.error('Export failed', err))
      },
      exportJson: () => {
        exportData(db, userId, 'json').catch((err) => console.error('Export failed', err))
      },
      exportTaxEnvelope: () => {
        exportData(db, userId, 'tax', { from: `${new Date().getFullYear()}-01-01` }).catch((err) =>
          console.error('Export failed', err),
        )
      },
    }),
    [navigate, openQuickAdd, addReceipt, openCheatsheet, forceSync, requestFocus, db, userId],
  )

  const items = useCommandIndex(actions)
  const findExpenses = useCallback(
    async (query: string): Promise<CommandItem[]> => {
      const rows = await searchExpenses(db, userId, query)
      return rows.map((row) => ({
        id: `expense:${row.id}`,
        group: 'Expenses',
        label: row.description || row.category_name,
        sublabel: `${row.date} · ${formatCurrency(row.amount, row.currency)}`,
        matchText: row.description,
        run: () =>
          navigate(
            `/${row.route_type}/panel/${row.panel_id}?month=${row.date.slice(0, 7)}#expense-${row.id}`,
          ),
      }))
    },
    [db, userId, navigate],
  )

  const value = useMemo<CommandPaletteContextValue>(
    () => ({ openPalette, openCheatsheet }),
    [openPalette, openCheatsheet],
  )

  return (
    <CommandPaletteContext.Provider value={value}>
      {children}
      <CommandPalette
        open={paletteOpen}
        items={items}
        searchExpenses={findExpenses}
        onClose={() => setPaletteOpen(false)}
      />
      <KeyboardCheatsheet open={cheatsheetOpen} onClose={() => setCheatsheetOpen(false)} />
    </CommandPaletteContext.Provider>
  )
}

export function useCommandPalette(): CommandPaletteContextValue | null {
  return useContext(CommandPaletteContext)
}
