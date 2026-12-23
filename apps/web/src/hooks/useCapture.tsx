import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { useAppState } from './useAppState'
import { useDatabase } from '../db/DatabaseContext'
import { useSync } from '../sync/SyncContext'
import { saveNewExpense, type NewExpenseInput } from '@pancakemaker/ledger/save-expense'
import { useCategories } from './useCategories'
import { usePanels } from './usePanels'
import { getCaptureHistory, type CategoryRow, type ExpenseRow } from '@pancakemaker/ledger/queries'
import { QuickAdd, type QuickAddPrefill } from '../components/QuickAdd'
import { CaptureBar, type UsualChip } from '../components/CaptureBar'
import { CaptureToast, type CaptureToastSummary } from '../components/CaptureToast'
import { decideCapture, type CaptureDecision } from '@pancakemaker/ledger/capture'
import { pickDefaultPanel } from '@pancakemaker/ledger/default-panel'
import { inferCategoryId, topUsuals, type HistoryEntry } from '@pancakemaker/ledger/usual'
import { formatCurrency } from '@pancakemaker/ledger/format'
import { localDateString } from '@pancakemaker/ledger/month'

export type { QuickAddPrefill }

const USUAL_CHIP_LIMIT = 6

function withTags(note: string, tags: readonly string[]): string {
  return [note, ...tags.map((t) => `+${t}`)].filter(Boolean).join(' ')
}

function toPrefill(capture: CaptureDecision): QuickAddPrefill {
  const unclear = capture.kind === 'prefill' ? capture : undefined
  return {
    amount: capture.amount !== null ? String(capture.amount) : unclear?.invalidAmount,
    description: withTags(capture.note, capture.tags) || undefined,
    categoryId: capture.category?.id,
    categoryHint: capture.category ? undefined : (unclear?.categoryToken ?? undefined),
  }
}

export interface CaptureContextValue {
  targetRouteId: string
  targetRouteLabel: string
  categories: CategoryRow[]
  openQuickAdd: (prefill?: QuickAddPrefill) => void
  openCaptureBar: () => void
}

// Exported so tests can provide a stub capture value without the full provider.
export const CaptureContext = createContext<CaptureContextValue | null>(null)

export function CaptureProvider({ children }: { children: ReactNode }) {
  const location = useLocation()
  const navigate = useNavigate()
  const { userId, personalRouteId, businessRouteId } = useAppState()
  const db = useDatabase()
  const { markPending, triggerSync, notifyLocalChange, tableVersions } = useSync()
  const expenseVersion = tableVersions['expenses'] ?? 0

  // Target route = the route in the current path, else Personal (Dashboard/Settings).
  const targetRouteType: 'personal' | 'business' = /^\/business(?:\/|$)/.test(location.pathname)
    ? 'business'
    : 'personal'
  const targetRouteId = targetRouteType === 'business' ? businessRouteId : personalRouteId
  const targetRouteLabel = targetRouteType === 'business' ? 'Business' : 'Personal'

  const { categories, load: loadCategories } = useCategories(targetRouteId)
  const { panels, loading: panelsLoading, load: loadPanels } = usePanels(targetRouteId, false)
  useEffect(() => {
    loadCategories()
    loadPanels()
  }, [loadCategories, loadPanels])

  const defaultPanel = useMemo(
    () => pickDefaultPanel(panels, targetRouteId),
    [panels, targetRouteId],
  )

  const [history, setHistory] = useState<HistoryEntry[]>([])
  const loadHistory = useCallback(async () => {
    setHistory(await getCaptureHistory(db, targetRouteId))
  }, [db, targetRouteId])
  useEffect(() => {
    loadHistory().catch((err: unknown) => console.error('Failed to load capture history:', err))
  }, [loadHistory, expenseVersion])

  const inferCategory = useCallback(
    (note: string) => {
      const id = inferCategoryId(note, history)
      return id ? categories.find((c) => c.id === id) : undefined
    },
    [history, categories],
  )

  const usuals = useMemo(
    () =>
      topUsuals(history, USUAL_CHIP_LIMIT).filter((u) =>
        categories.some((c) => c.id === u.categoryId),
      ),
    [history, categories],
  )
  const usualChips = useMemo<UsualChip[]>(
    () =>
      usuals.map((u, i) => ({
        key: String(i),
        label: u.description,
        detail: `${formatCurrency(u.amount, u.currency)} · ${categories.find((c) => c.id === u.categoryId)?.name ?? ''}`,
      })),
    [usuals, categories],
  )

  const [open, setOpen] = useState(false)
  const [prefill, setPrefill] = useState<QuickAddPrefill | undefined>(undefined)
  const [barOpen, setBarOpen] = useState(false)
  const [toast, setToast] = useState<CaptureToastSummary | null>(null)

  // A `:` hand-off lands on the category unless it is already known.
  const autoFocusField: 'amount' | 'category' =
    prefill && !prefill.categoryId ? 'category' : 'amount'

  const openQuickAdd = useCallback((next?: QuickAddPrefill) => {
    setPrefill(next)
    setOpen(true)
  }, [])

  const openCaptureBar = useCallback(() => setBarOpen(true), [])
  const dismissToast = useCallback(() => setToast(null), [])
  const submittingRef = useRef(false)

  const handleAdd = useCallback(
    async (data: NewExpenseInput) => {
      let saved!: ExpenseRow
      await db.transaction(async (tx) => {
        saved = await saveNewExpense(tx, userId, data)
      })
      setHistory((rows) => [
        {
          description: saved.description ?? '',
          category_id: saved.category_id,
          amount: saved.amount,
          currency: saved.currency,
          date: saved.date,
        },
        ...rows,
      ])
      markPending()
      triggerSync()
      notifyLocalChange(['expenses'])
    },
    [db, userId, markPending, triggerSync, notifyLocalChange],
  )

  const describeDestination = useCallback(
    (input: string) => {
      const details = decideCapture(input, categories, defaultPanel, inferCategory)
      if (details.kind === 'create') return `${targetRouteLabel} · ${details.category.name} · Today`
      return input.trim()
        ? `${targetRouteLabel} · Today · Review before saving`
        : `${targetRouteLabel} · Today`
    },
    [categories, defaultPanel, inferCategory, targetRouteLabel],
  )

  const submitCapture = useCallback(
    async (input: string) => {
      // Guard against a second Enter landing while the first create is in flight —
      // without it a fast double-press writes the expense twice.
      if (submittingRef.current) return
      const decision = decideCapture(input, categories, defaultPanel, inferCategory)

      if (decision.kind === 'create') {
        const cents = Math.round(decision.amount * 100)
        submittingRef.current = true
        setBarOpen(false)
        try {
          await handleAdd({
            panelId: decision.panel.id,
            categoryId: decision.category.id,
            amount: cents,
            currency: decision.panel.currency,
            date: localDateString(),
            description: withTags(decision.note, decision.tags) || undefined,
          })
          setToast({
            route: targetRouteLabel,
            category: decision.category.name,
            amount: formatCurrency(cents, decision.panel.currency),
          })
        } catch (err) {
          // The one-shot write failed — fall back to the full form so the user can
          // retry rather than losing the capture to an unhandled rejection.
          console.error('Quick capture failed; opening the form to retry', err)
          openQuickAdd(toPrefill(decision))
        } finally {
          submittingRef.current = false
        }
        return
      }

      openQuickAdd(toPrefill(decision))
      setBarOpen(false)
    },
    [categories, defaultPanel, inferCategory, handleAdd, openQuickAdd, targetRouteLabel],
  )

  const pickUsual = useCallback(
    async (key: string) => {
      if (submittingRef.current) return
      const usual = usuals[Number(key)]
      const category = usual && categories.find((c) => c.id === usual.categoryId)
      if (!usual || !category) return
      setBarOpen(false)
      const known = { description: usual.description, categoryId: category.id }
      const panel = pickDefaultPanel(panels, targetRouteId, usual.currency)
      if (panel?.currency !== usual.currency) {
        openQuickAdd({
          ...known,
          amountHint:
            panel &&
            `Usually ${formatCurrency(usual.amount, usual.currency)}. Enter the amount in ${panel.currency}.`,
        })
        return
      }
      submittingRef.current = true
      try {
        await handleAdd({
          panelId: panel.id,
          categoryId: category.id,
          amount: usual.amount,
          currency: usual.currency,
          date: localDateString(),
          description: usual.description,
        })
        setToast({
          route: targetRouteLabel,
          category: category.name,
          amount: formatCurrency(usual.amount, usual.currency),
        })
      } catch (error) {
        console.error('Could not save usual expense:', error)
        openQuickAdd({ ...known, amount: String(usual.amount / 100), currency: usual.currency })
      } finally {
        submittingRef.current = false
      }
    },
    [usuals, categories, panels, targetRouteId, handleAdd, openQuickAdd, targetRouteLabel],
  )

  const openFullForm = useCallback(
    (input: string) => {
      setBarOpen(false)
      openQuickAdd(
        input.trim()
          ? toPrefill(decideCapture(input, categories, defaultPanel, inferCategory))
          : undefined,
      )
    },
    [categories, defaultPanel, inferCategory, openQuickAdd],
  )

  // The PWA's "Log expense" home-screen shortcut opens /?capture=1.
  useEffect(() => {
    const params = new URLSearchParams(location.search)
    if (params.get('capture') !== '1') return
    params.delete('capture')
    const search = params.toString()
    navigate({ pathname: location.pathname, search: search ? `?${search}` : '' }, { replace: true })
    setBarOpen(true)
  }, [location.pathname, location.search, navigate])

  const value = useMemo<CaptureContextValue>(
    () => ({ targetRouteId, targetRouteLabel, categories, openQuickAdd, openCaptureBar }),
    [targetRouteId, targetRouteLabel, categories, openQuickAdd, openCaptureBar],
  )

  return (
    <CaptureContext.Provider value={value}>
      {children}
      <QuickAdd
        open={open}
        onClose={() => setOpen(false)}
        categories={categories}
        panels={panelsLoading ? undefined : panels}
        onAdd={handleAdd}
        personalRouteId={personalRouteId}
        routeLabel={targetRouteLabel}
        autoFocusField={autoFocusField}
        prefill={prefill}
        defaultCategoryId={history[0]?.category_id}
      />
      <CaptureBar
        open={barOpen}
        routeLabel={targetRouteLabel}
        onSubmit={submitCapture}
        onClose={() => setBarOpen(false)}
        usuals={usualChips}
        onPickUsual={pickUsual}
        onMore={openFullForm}
        describeDestination={describeDestination}
      />
      <CaptureToast summary={toast} onDismiss={dismissToast} />
    </CaptureContext.Provider>
  )
}

export function useCapture(): CaptureContextValue | null {
  return useContext(CaptureContext)
}
