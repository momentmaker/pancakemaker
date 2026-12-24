import { useEffect, useMemo, useState } from 'react'
import type { NavigateOptions } from 'react-router-dom'
import { useAppState } from './useAppState'
import { useDatabase } from '../db/DatabaseContext'
import { useSync } from '../sync/SyncContext'
import { useCategories } from './useCategories'
import { usePanels } from './usePanels'
import { getRecentExpenses, type RecentExpenseRow } from '@pancakemaker/ledger/queries'
import { getLenses, type LensSummary } from '@pancakemaker/ledger/lenses'
import { navItems } from '../components/nav-items'
import { formatCurrency } from '@pancakemaker/ledger/format'
import { localDateString } from '@pancakemaker/ledger/month'
import { yearToClose } from '../lib/closing-year'
import type { CommandItem } from '../lib/command-palette/types'

const RECENT_LIMIT = 50

// The effects the palette can run, injected by the provider so this hook stays
// about data assembly (and is testable with spies).
export interface CommandActions {
  navigate: (to: string, options?: NavigateOptions) => void
  openQuickAdd: () => void
  addReceipt?: () => void
  openCheatsheet: () => void
  syncNow: () => void
  focusExpense: (id: string) => void
  exportCsv: () => void
  exportJson: () => void
  openTaxPack: () => void
}

// Builds the command palette's grouped index from live data — routes, both
// routes' categories and panels, and recent expenses — each carrying a run().
export function useCommandIndex(actions: CommandActions): CommandItem[] {
  const { userId, personalRouteId, businessRouteId } = useAppState()
  const db = useDatabase()
  const { tableVersions } = useSync()
  const expenseVersion = tableVersions['expenses'] ?? 0

  const personalCats = useCategories(personalRouteId)
  const businessCats = useCategories(businessRouteId)
  const personalPanels = usePanels(personalRouteId, false)
  const businessPanels = usePanels(businessRouteId, false)

  const loadPersonalCats = personalCats.load
  const loadBusinessCats = businessCats.load
  const loadPersonalPanels = personalPanels.load
  const loadBusinessPanels = businessPanels.load
  useEffect(() => {
    loadPersonalCats()
    loadBusinessCats()
    loadPersonalPanels()
    loadBusinessPanels()
  }, [loadPersonalCats, loadBusinessCats, loadPersonalPanels, loadBusinessPanels])

  const [lenses, setLenses] = useState<LensSummary[]>([])
  useEffect(() => {
    let cancelled = false
    getLenses(db, userId)
      .then((rows) => {
        if (!cancelled) setLenses(rows)
      })
      // A failed load leaves the lenses group empty; the palette stays usable.
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [db, userId, expenseVersion])

  const [recent, setRecent] = useState<RecentExpenseRow[]>([])
  useEffect(() => {
    let cancelled = false
    getRecentExpenses(db, userId, RECENT_LIMIT)
      .then((rows) => {
        if (!cancelled) setRecent(rows)
      })
      // A failed load leaves the recent group empty; the palette stays usable.
      .catch(() => {})
    return () => {
      cancelled = true
    }
    // expenseVersion bumps on any expense mutation (incl. the palette's own
    // "Add expense"), keeping the index fresh rather than a stale snapshot.
  }, [db, userId, expenseVersion])

  return useMemo<CommandItem[]>(() => {
    const items: CommandItem[] = []

    for (const item of navItems) {
      items.push({
        id: `route:${item.to}`,
        group: 'Routes',
        label: item.label,
        matchText: item.label,
        run: () => actions.navigate(item.to),
      })
    }
    items.push({
      id: 'route:/upcoming',
      group: 'Routes',
      label: 'Upcoming',
      matchText: 'Upcoming bills subscriptions renewals recurring',
      run: () => actions.navigate('/upcoming'),
    })
    items.push({
      id: 'route:/lenses',
      group: 'Routes',
      label: 'Lenses',
      matchText: 'Lenses tags projects trips',
      run: () => actions.navigate('/lenses'),
    })
    items.push({
      id: 'route:/year',
      group: 'Routes',
      label: 'Yearly review',
      matchText: 'Yearly review annual heatmap comparison',
      run: () => actions.navigate('/year'),
    })
    items.push({
      id: 'route:/year/pancakes',
      group: 'Routes',
      label: 'Year in pancakes',
      matchText: 'Year in pancakes look back cards share wrapped',
      run: () => actions.navigate(`/year/${yearToClose(localDateString())}/pancakes`),
    })
    items.push({
      id: 'route:/year/close',
      group: 'Routes',
      label: 'Close the year',
      matchText: 'Close the year taxes missing receipts duplicates checklist',
      run: () => actions.navigate(`/year/${yearToClose(localDateString())}/close`),
    })

    const routeCats = [
      { routeType: 'personal' as const, label: 'Personal', cats: personalCats.categories },
      { routeType: 'business' as const, label: 'Business', cats: businessCats.categories },
    ]
    for (const { routeType, label, cats } of routeCats) {
      for (const c of cats) {
        items.push({
          id: `category:${c.id}`,
          group: 'Categories',
          label: c.name,
          sublabel: label,
          matchText: `${c.name} ${label}`,
          run: () => actions.navigate(`/${routeType}/category/${c.id}`),
        })
      }
    }

    const routePanels = [
      { routeType: 'personal' as const, label: 'Personal', panels: personalPanels.panels },
      { routeType: 'business' as const, label: 'Business', panels: businessPanels.panels },
    ]
    for (const { routeType, label, panels } of routePanels) {
      for (const p of panels) {
        items.push({
          id: `panel:${p.id}`,
          group: 'Panels',
          label: p.name,
          sublabel: label,
          matchText: `${p.name} ${label}`,
          run: () => actions.navigate(`/${routeType}/panel/${p.id}`),
        })
      }
    }

    for (const lens of lenses) {
      items.push({
        id: `lens:${lens.name}`,
        group: 'Lenses',
        label: `+${lens.name}`,
        sublabel: `${lens.count} ${lens.count === 1 ? 'expense' : 'expenses'}`,
        matchText: `${lens.name} lens tag`,
        run: () => actions.navigate(`/lens/${encodeURIComponent(lens.name)}`),
      })
    }

    for (const e of recent) {
      const month = e.date.slice(0, 7)
      items.push({
        id: `expense:${e.id}`,
        group: 'Recent expenses',
        label: e.description || '(no note)',
        sublabel: `${e.category_name} · ${formatCurrency(e.amount, e.currency)}`,
        matchText: `${e.description} ${e.category_name} ${(e.amount / 100).toFixed(2)}`,
        run: () => {
          // requestFocus lands the cursor once the detail view's rows register;
          // the month seeds the detail view so the target row is rendered.
          actions.focusExpense(e.id)
          actions.navigate(`/${e.route_type}/category/${e.category_id}`, {
            state: { month },
          })
        },
      })
    }

    items.push({
      id: 'action:add-expense',
      group: 'Actions',
      label: 'Add expense',
      matchText: 'Add expense new',
      run: actions.openQuickAdd,
    })
    if (actions.addReceipt) {
      items.push(
        {
          id: 'action:add-receipt',
          group: 'Actions',
          label: 'Add receipt',
          matchText: 'Add receipt scan photo invoice',
          run: actions.addReceipt,
        },
        {
          id: 'route:/receipts',
          group: 'Routes',
          label: 'Receipts to review',
          matchText: 'Receipts to review tray',
          run: () => actions.navigate('/receipts'),
        },
      )
    }
    items.push({
      id: 'action:export-csv',
      group: 'Actions',
      label: 'Export CSV',
      matchText: 'Export CSV data',
      run: actions.exportCsv,
    })
    items.push({
      id: 'action:export-json',
      group: 'Actions',
      label: 'Export JSON',
      matchText: 'Export JSON data',
      run: actions.exportJson,
    })
    items.push({
      id: 'action:tax-pack',
      group: 'Actions',
      label: 'Tax Pack',
      matchText: 'Tax Pack export accountant business deductible receipts zip',
      run: actions.openTaxPack,
    })
    items.push({
      id: 'action:cheatsheet',
      group: 'Actions',
      label: 'Open keyboard cheatsheet',
      matchText: 'Open keyboard cheatsheet shortcuts help',
      run: actions.openCheatsheet,
    })
    items.push({
      id: 'action:sync',
      group: 'Actions',
      label: 'Sync now',
      matchText: 'Sync now refresh',
      run: actions.syncNow,
    })

    return items
  }, [
    actions,
    personalCats.categories,
    businessCats.categories,
    personalPanels.panels,
    businessPanels.panels,
    lenses,
    recent,
  ])
}
