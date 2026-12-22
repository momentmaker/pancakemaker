import { useEffect, useState, useMemo, useCallback } from 'react'
import { useParams, useLocation, Link } from 'react-router-dom'
import { useDatabase } from '../db/DatabaseContext'
import { useAppState } from '../hooks/useAppState'
import { useRoutePrefix } from '../demo/demo-context'
import { useExpenses } from '../hooks/useExpenses'
import { useUndo } from '../hooks/useUndo'
import { deletedMessage, stoppedMessage } from '../lib/undo-messages'
import { useCategories } from '../hooks/useCategories'
import { useExchangeRates } from '../hooks/useExchangeRates'
import { useExpenseListCursor } from '../hooks/useExpenseListCursor'
import { useMonthScrub } from '../hooks/useMonthScrub'
import { useBrowsingMonth } from '../hooks/useBrowsingMonth'
import { addMonths, localDateString } from '../lib/month'
import {
  getPanelsByRoute,
  getCategoryMonthlyTrend,
  type PanelRow,
  type MonthlyTotal,
  type ExpenseRow as Expense,
} from '../db/queries'
import { AmountDisplay } from '../components/AmountDisplay'
import { Button } from '../components/Button'
import { ExpenseRow } from '../components/ExpenseRow'
import { EmptyState } from '../components/EmptyState'
import { MonthPicker } from '../components/MonthPicker'
import { QuickAdd } from '../components/QuickAdd'
import { UnconvertedNote } from '../components/UnconvertedNote'
import { summarizeUnconverted } from '../lib/currency'
import { SparkBars } from '../components/SparkBars'
import { CategoryExpenseReviews } from '../components/CategoryExpenseReviews'
import { summarizeExpenseReviews, type BuyAgain } from '../lib/expense-review'

function monthLabel(month: string): string {
  const [y, m] = month.split('-')
  return new Date(parseInt(y), parseInt(m) - 1).toLocaleDateString('en-US', { month: 'short' })
}

export function CategoryDetail() {
  const { categoryId } = useParams<{ categoryId: string }>()
  const location = useLocation()
  const prefix = useRoutePrefix()
  const routeType = location.pathname.includes('/business') ? 'business' : 'personal'
  const { userId, personalRouteId, businessRouteId, baseCurrency } = useAppState()
  const routeId = routeType === 'personal' ? personalRouteId : businessRouteId
  const db = useDatabase()

  const { month, setMonth } = useBrowsingMonth()
  useMonthScrub((delta) => setMonth(addMonths(month, delta)))
  const [trend, setTrend] = useState<MonthlyTotal[]>([])
  const [panels, setPanels] = useState<PanelRow[]>([])
  const [allPanels, setAllPanels] = useState<PanelRow[]>([])
  const [collapsedPanels, setCollapsedPanels] = useState<Set<string>>(new Set())
  const [showQuickAdd, setShowQuickAdd] = useState(false)
  const [reviewFilter, setReviewFilter] = useState<{ view: string; choice: BuyAgain } | null>(null)

  const { categories, load: loadCategories } = useCategories(routeId)
  const {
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
  } = useExpenses({
    categoryId: categoryId!,
    month,
  })
  const { convert, canConvert } = useExchangeRates(baseCurrency)
  const reviewView = `${categoryId}/${month}`
  const reviewSummary = useMemo(
    () => summarizeExpenseReviews(expenses, convert),
    [expenses, convert],
  )
  const selectedReview =
    reviewFilter?.view === reviewView && reviewSummary.groups[reviewFilter.choice].count > 0
      ? reviewFilter.choice
      : null
  const visibleExpenses = useMemo(
    () =>
      selectedReview
        ? expenses.filter((expense) => expense.amount > 0 && expense.buy_again === selectedReview)
        : expenses,
    [expenses, selectedReview],
  )

  const category = useMemo(
    () => categories.find((c) => c.id === categoryId),
    [categories, categoryId],
  )

  const loadData = useCallback(async () => {
    load()
    const [trendData, allP] = await Promise.all([
      getCategoryMonthlyTrend(db, categoryId!, month, convert),
      getPanelsByRoute(db, routeId, true),
    ])
    setTrend(trendData)
    setAllPanels(allP)
    setPanels(allP.filter((p) => p.is_archived === 0))
  }, [db, categoryId, month, routeId, load, convert])

  useEffect(() => {
    loadCategories()
  }, [loadCategories])

  useEffect(() => {
    loadData()
  }, [loadData])

  const panelMap = useMemo(() => {
    const map = new Map<string, PanelRow>()
    for (const p of allPanels) map.set(p.id, p)
    return map
  }, [allPanels])

  const panelGroups = useMemo(() => {
    const groups = new Map<string, typeof expenses>()
    for (const e of visibleExpenses) {
      const existing = groups.get(e.panel_id) ?? []
      existing.push(e)
      groups.set(e.panel_id, existing)
    }
    return Array.from(groups.entries()).map(([panelId, panelExpenses]) => {
      const panel = panelMap.get(panelId)
      const currency = panel?.currency ?? baseCurrency
      const subtotal = panelExpenses.reduce(
        (sum, e) => sum + convert(e.amount, e.currency, currency),
        0,
      )
      const unconverted = summarizeUnconverted(panelExpenses, (from) => canConvert(from, currency))
      const dateGroups = new Map<string, typeof expenses>()
      for (const e of panelExpenses) {
        const existing = dateGroups.get(e.date) ?? []
        existing.push(e)
        dateGroups.set(e.date, existing)
      }
      const sortedDates = Array.from(dateGroups.entries()).sort(([a], [b]) => b.localeCompare(a))
      return { panelId, panel, currency, panelExpenses, subtotal, unconverted, sortedDates }
    })
  }, [visibleExpenses, panelMap, baseCurrency, convert, canConvert])

  const orderedExpenseIds = useMemo(
    () =>
      panelGroups
        .filter((group) => !collapsedPanels.has(group.panelId))
        .flatMap((group) => group.sortedDates.flatMap(([, ex]) => ex.map((e) => e.id))),
    [panelGroups, collapsedPanels],
  )
  const { containerRef, activeId, rowRef } = useExpenseListCursor(orderedExpenseIds)

  const convertedTotal = useMemo(
    () => expenses.reduce((sum, e) => sum + convert(e.amount, e.currency), 0),
    [expenses, convert],
  )
  const unconverted = useMemo(
    () => summarizeUnconverted(expenses, canConvert),
    [expenses, canConvert],
  )
  const unconvertedSpending = useMemo(
    () =>
      summarizeUnconverted(
        expenses.filter((expense) => expense.amount > 0),
        canConvert,
      ),
    [expenses, canConvert],
  )

  const sparkData = useMemo(
    () => trend.map((t) => ({ label: monthLabel(t.month), value: t.total })),
    [trend],
  )

  const togglePanel = useCallback((panelId: string) => {
    setCollapsedPanels((prev) => {
      const next = new Set(prev)
      if (next.has(panelId)) next.delete(panelId)
      else next.add(panelId)
      return next
    })
  }, [])

  const handleAdd = useCallback(
    async (data: Parameters<typeof add>[0]) => {
      await add(data)
      const trendData = await getCategoryMonthlyTrend(db, categoryId!, month, convert)
      setTrend(trendData)
    },
    [add, db, categoryId, month, convert],
  )

  const handleDuplicate = useCallback(
    async (expense: Expense) => {
      await handleAdd({
        panelId: expense.panel_id,
        categoryId: expense.category_id,
        amount: expense.amount,
        currency: expense.currency,
        date: localDateString(),
        description: expense.description || undefined,
      })
    },
    [handleAdd],
  )

  const undo = useUndo()
  const refreshTrend = useCallback(async () => {
    const trendData = await getCategoryMonthlyTrend(db, categoryId!, month, convert)
    setTrend(trendData)
  }, [db, categoryId, month, convert])

  const handleRemove = useCallback(
    async (id: string) => {
      const expense = expenses.find((e) => e.id === id)
      await remove(id)
      await refreshTrend()
      if (!expense) return
      undo?.offerUndo({
        message: deletedMessage(expense),
        undo: async () => {
          await restore(id)
          await refreshTrend()
        },
      })
    },
    [expenses, remove, restore, refreshTrend, undo],
  )

  const handleRemoveTag = useCallback(
    async (expenseId: string, tag: string) => {
      await removeTag(expenseId, tag)
      undo?.offerUndo({
        message: `Removed +${tag}`,
        undo: () => addTags(expenseId, [tag]),
      })
    },
    [removeTag, addTags, undo],
  )

  const handleStopRecurring = useCallback(
    async (expense: Expense) => {
      const stopped = await stopRecurring(expense)
      await refreshTrend()
      undo?.offerUndo({
        message: stoppedMessage(expense),
        undo: async () => {
          await undoStopRecurring(stopped)
          await refreshTrend()
        },
      })
    },
    [stopRecurring, undoStopRecurring, refreshTrend, undo],
  )

  const handleUpdateAmount = useCallback(
    async (id: string, amount: number) => {
      await update(id, { amount })
      const trendData = await getCategoryMonthlyTrend(db, categoryId!, month, convert)
      setTrend(trendData)
    },
    [update, db, categoryId, month, convert],
  )

  const handleUpdateDescription = useCallback(
    async (id: string, description: string) => {
      await update(id, { description: description || undefined })
    },
    [update],
  )

  const routeLabel = routeType.charAt(0).toUpperCase() + routeType.slice(1)

  if (!category) {
    return (
      <div className="flex justify-center py-12">
        <div className="h-6 w-6 animate-spin rounded-full border-2 border-neon-cyan border-t-transparent" />
      </div>
    )
  }

  return (
    <div>
      <div className="flex items-center gap-2 text-sm text-text-muted">
        <Link to={`${prefix}/${routeType}`} className="transition-colors hover:text-neon-cyan">
          {routeLabel}
        </Link>
        <span>/</span>
        <span className="text-text-primary">{category.name}</span>
      </div>

      <div className="mt-4 flex items-start justify-between">
        <div>
          <div className="flex items-center gap-2">
            <span
              className="inline-block h-3 w-3 rounded-full"
              style={{ backgroundColor: category.color }}
            />
            <h1 className="font-mono text-2xl font-bold" style={{ color: category.color }}>
              {category.name}
            </h1>
          </div>
          <div className="mt-1 flex items-center gap-3">
            <span style={{ color: category.color }}>
              <AmountDisplay amount={convertedTotal} currency={baseCurrency} size="md" />
            </span>
            <span className="text-xs text-text-muted">
              {expenses.length} {expenses.length === 1 ? 'expense' : 'expenses'}
            </span>
          </div>
          <UnconvertedNote summary={unconverted} />
          <div className="mt-3">
            <MonthPicker month={month} onChange={setMonth} />
          </div>
        </div>
        <Button data-fhint onClick={() => setShowQuickAdd(true)}>
          +<span className="hidden sm:inline"> Add Expense</span>
        </Button>
      </div>

      {sparkData.length > 0 && (
        <div className="mt-4">
          <SparkBars
            data={sparkData}
            color={category.color}
            currency={baseCurrency}
            highlightLast
          />
        </div>
      )}

      <CategoryExpenseReviews
        summary={reviewSummary}
        currency={baseCurrency}
        unconverted={unconvertedSpending}
        selected={selectedReview}
        onSelect={(choice) => setReviewFilter(choice ? { view: reviewView, choice } : null)}
      />

      <div className="mt-6">
        {loading ? (
          <div className="flex justify-center py-8">
            <div className="h-6 w-6 animate-spin rounded-full border-2 border-neon-cyan border-t-transparent" />
          </div>
        ) : expenses.length === 0 ? (
          <EmptyState
            message="No expenses in this category yet"
            action="Add your first expense"
            onAction={() => setShowQuickAdd(true)}
          />
        ) : (
          <div ref={containerRef} className="flex flex-col gap-6">
            {panelGroups.map((group) => {
              const { panelId, panel, panelExpenses, sortedDates } = group
              const collapsed = collapsedPanels.has(panelId)
              return (
                <div
                  key={panelId}
                  className="rounded-md border-l-2 pl-4"
                  style={{ borderLeftColor: category.color }}
                >
                  <button
                    onClick={() => togglePanel(panelId)}
                    className="flex w-full items-center justify-between py-2"
                  >
                    <div className="flex items-center gap-3">
                      <span className="font-mono text-sm font-semibold text-text-primary">
                        {panel?.name ?? 'Unknown Panel'}
                      </span>
                      <span className="text-xs text-text-muted">
                        <AmountDisplay
                          amount={group.subtotal}
                          currency={group.currency}
                          size="sm"
                        />
                        {' · '}
                        {panelExpenses.length} {panelExpenses.length === 1 ? 'expense' : 'expenses'}
                      </span>
                    </div>
                    <span className="text-xs text-text-muted">{collapsed ? '▸' : '▾'}</span>
                  </button>
                  <UnconvertedNote summary={group.unconverted} />

                  {!collapsed && (
                    <div className="flex flex-col gap-4 pb-2">
                      {sortedDates.map(([date, dateExpenses]) => (
                        <div key={date}>
                          <h3 className="mb-2 font-mono text-xs font-medium text-text-muted">
                            {new Date(date + 'T00:00:00').toLocaleDateString('en-US', {
                              weekday: 'short',
                              month: 'short',
                              day: 'numeric',
                            })}
                          </h3>
                          <div className="flex flex-col gap-1">
                            {dateExpenses.map((expense) => (
                              <ExpenseRow
                                key={expense.id}
                                ref={rowRef(expense.id)}
                                expense={expense}
                                onUpdateAmount={handleUpdateAmount}
                                onUpdateDescription={handleUpdateDescription}
                                onDuplicate={handleDuplicate}
                                onDelete={handleRemove}
                                onStopRecurring={handleStopRecurring}
                                tags={tagsByExpense.get(expense.id)}
                                tagLinkPrefix={prefix}
                                onRemoveTag={handleRemoveTag}
                                cursored={activeId === expense.id}
                              />
                            ))}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </div>

      <button
        onClick={() => setShowQuickAdd(true)}
        className="fixed bottom-20 right-6 z-40 flex h-14 w-14 items-center justify-center rounded-full bg-neon-cyan text-bg-primary shadow-lg shadow-neon-cyan/20 transition-transform hover:scale-105 active:scale-95 sm:hidden"
        aria-label="Add expense"
      >
        <svg width="24" height="24" viewBox="0 0 24 24" fill="none">
          <path d="M12 5v14M5 12h14" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
        </svg>
      </button>

      <QuickAdd
        open={showQuickAdd}
        onClose={() => setShowQuickAdd(false)}
        lockedCategoryId={categoryId}
        categories={categories}
        panels={panels}
        onAdd={handleAdd}
      />
    </div>
  )
}
