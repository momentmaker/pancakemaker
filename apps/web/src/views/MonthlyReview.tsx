import { useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { AmountDisplay } from '../components/AmountDisplay'
import { Card } from '../components/Card'
import { ExpensePreviewRow } from '../components/ExpensePreviewRow'
import { EmptyState } from '../components/EmptyState'
import { MonthPicker } from '../components/MonthPicker'
import { ReportFrame, ReportSummary } from '../components/ReportFrame'
import { UnconvertedNote } from '../components/UnconvertedNote'
import { useDatabase } from '../db/DatabaseContext'
import { getDashboardExpenses, type DashboardExpenseRow } from '@pancakemaker/ledger/queries'
import { useAppState } from '../hooks/useAppState'
import { useBrowsingMonth } from '../hooks/useBrowsingMonth'
import { useExchangeRates } from '../hooks/useExchangeRates'
import { useMonthScrub } from '../hooks/useMonthScrub'
import { summarizeUnconverted } from '../lib/currency'
import { formatCurrency, formatSpendingChange } from '@pancakemaker/ledger/format'
import { addMonths, currentMonth, daysInMonth, formatMonth } from '@pancakemaker/ledger/month'
import {
  comparableExpenses,
  compareMonthlySpending,
  summarizeMonthlyActivity,
  type SpendingChange,
} from '../lib/monthly-review'
import { monthComparisonPeriod, reportRouteIds, reportScope } from '../lib/reports'
import { useSync } from '../sync/SyncContext'

function CategoryChange({
  change,
  month,
  previousMonth,
  personalRouteId,
  currency,
  open,
}: {
  change: SpendingChange
  month: string
  previousMonth: string
  personalRouteId: string
  currency: string
  open: boolean
}) {
  const { label, current, previous, difference, driver } = change
  const sample = current.expenses[0] ?? previous.expenses[0]
  const personal = sample.route_id === personalRouteId

  return (
    <details className="group border-t border-border-dim" open={open || undefined}>
      <summary className="grid min-h-16 cursor-pointer list-none grid-cols-[auto_minmax(0,1fr)_auto_auto] items-center gap-2 rounded-md px-2 py-3 hover:bg-bg-elevated/50 focus-visible:outline-neon-cyan sm:gap-3 sm:px-3 [&::-webkit-details-marker]:hidden">
        <span
          aria-hidden="true"
          className="size-2 rounded-full"
          style={{ backgroundColor: sample.category_color }}
        />
        <span className="min-w-0">
          <span className="block wrap-break-word text-sm font-semibold text-text-primary">
            {label}
          </span>
          <span className="block wrap-break-word text-xs text-text-secondary">
            <span className={personal ? 'text-neon-violet' : 'text-neon-blue'}>
              {personal ? 'Personal' : 'Business'}
            </span>
            {driver && (
              <>
                {' '}
                · {formatCurrency(Math.abs(driver.difference), currency)}{' '}
                {driver.difference > 0 ? 'more' : 'less'} for {driver.description}
              </>
            )}
          </span>
        </span>
        <span
          className={`font-mono text-sm font-semibold ${difference > 0 ? 'text-neon-amber' : 'text-neon-cyan'}`}
        >
          {formatSpendingChange(difference, currency)}
        </span>
        <svg
          width="14"
          height="14"
          viewBox="0 0 24 24"
          fill="none"
          aria-hidden="true"
          className="text-text-secondary transition-transform group-open:rotate-90"
        >
          <path
            d="m9 6 6 6-6 6"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </svg>
      </summary>
      <div className="grid gap-4 border-t border-border-dim/60 px-2 py-3 sm:grid-cols-2 sm:px-3">
        {(
          [
            [month, current],
            [previousMonth, previous],
          ] as const
        ).map(([period, group]) => (
          <section key={period} className="min-w-0">
            <h3 className="flex items-center justify-between gap-2 text-xs font-semibold text-text-secondary">
              {formatMonth(period)}
              <AmountDisplay amount={group.total} currency={currency} size="sm" />
            </h3>
            {group.expenses.length === 0 && (
              <p className="mt-2 text-xs text-text-secondary">No logged expenses</p>
            )}
            <ul className="mt-1 divide-y divide-border-dim/60">
              {group.expenses.map((row) => (
                <li key={row.id}>
                  <ExpensePreviewRow
                    expense={row}
                    route={row.route_id === personalRouteId ? 'personal' : 'business'}
                  />
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </details>
  )
}

export function MonthlyReview() {
  const [params] = useSearchParams()
  const scope = reportScope(params.get('scope'))
  const { month: browsingMonth, setMonth } = useBrowsingMonth()
  const now = new Date()
  const thisMonth = currentMonth(now)
  const month = browsingMonth <= thisMonth ? browsingMonth : thisMonth
  const { previousMonth, throughDay, label } = monthComparisonPeriod(month, now)
  const selectMonth = (value: string) => {
    if (value <= thisMonth) setMonth(value)
  }
  useMonthScrub((delta) => selectMonth(addMonths(month, delta)))

  const db = useDatabase()
  const { personalRouteId, businessRouteId, baseCurrency } = useAppState()
  const [firstRoute, secondRoute] = reportRouteIds(scope, personalRouteId, businessRouteId)
  const { dataVersion } = useSync()
  const { convert, canConvert } = useExchangeRates(baseCurrency)
  const viewKey = month + '/' + firstRoute + '/' + secondRoute
  const [data, setData] = useState<{
    key: string
    current: DashboardExpenseRow[]
    previous: DashboardExpenseRow[]
  } | null>(null)
  const [failedKey, setFailedKey] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    setFailedKey(null)
    Promise.all([
      getDashboardExpenses(db, firstRoute, secondRoute, month),
      getDashboardExpenses(db, firstRoute, secondRoute, previousMonth),
    ])
      .then(([current, previous]) => {
        if (active) setData({ key: viewKey, current, previous })
      })
      .catch(() => {
        if (active) setFailedKey(viewKey)
      })
    return () => {
      active = false
    }
  }, [db, firstRoute, secondRoute, month, previousMonth, viewKey, dataVersion])

  const review = useMemo(() => {
    if (data?.key !== viewKey) return null
    const current = comparableExpenses(data.current, throughDay)
    const previous = comparableExpenses(data.previous, throughDay)
    const rows = [...current, ...previous]
    const unconverted = summarizeUnconverted(current, canConvert)
    const partialCategories = new Set(
      rows.filter(({ currency }) => !canConvert(currency)).map(({ category_id }) => category_id),
    )
    const sum = (expenses: DashboardExpenseRow[]) =>
      expenses.reduce((total, row) => total + convert(row.amount, row.currency), 0)
    const total = sum(current)
    const hasPreviousHistory = data.previous.length > 0
    const previousTotal = sum(previous)
    const recurring = (expenses: DashboardExpenseRow[]) =>
      expenses.filter((row) => row.panel_recurrence_type !== null)
    const currentRecurring = recurring(current)
    const previousRecurring = recurring(previous)
    const recurringChange =
      currentRecurring.length + previousRecurring.length > 0
        ? sum(currentRecurring) - sum(previousRecurring)
        : null
    return {
      currentCount: current.length,
      activity: summarizeMonthlyActivity(current, throughDay ?? daysInMonth(month), convert),
      hasPreviousHistory,
      total,
      previousTotal,
      unconverted,
      comparisonIncomplete: partialCategories.size > 0,
      recurringChange,
      usesConversion: rows.some(
        ({ currency }) => currency !== baseCurrency && canConvert(currency),
      ),
      changes: compareMonthlySpending(
        current.filter(({ category_id }) => !partialCategories.has(category_id)),
        previous.filter(({ category_id }) => !partialCategories.has(category_id)),
        convert,
      ),
    }
  }, [data, viewKey, throughDay, month, baseCurrency, canConvert, convert])
  const difference =
    review && review.hasPreviousHistory && !review.comparisonIncomplete
      ? review.total - review.previousTotal
      : null

  return (
    <ReportFrame
      title="Monthly review"
      period="month"
      month={month}
      scope={scope}
      picker={
        <MonthPicker month={month} onChange={selectMonth} nextDisabled={month === thisMonth} wide />
      }
    >
      {failedKey === viewKey ? (
        <p role="alert" className="text-sm text-red-400">
          Couldn’t load this review. Try choosing another month.
        </p>
      ) : !review ? (
        <p role="status" className="text-sm text-text-secondary">
          Loading review…
        </p>
      ) : (
        <>
          <ReportSummary
            label={throughDay === null ? 'Total logged' : 'Spent so far'}
            amount={review.total}
            currency={baseCurrency}
            context={review.hasPreviousHistory ? label : formatMonth(month)}
            change={
              difference === null
                ? undefined
                : { text: formatSpendingChange(difference, baseCurrency), direction: difference }
            }
          />
          <UnconvertedNote summary={review.unconverted} />
          {review.comparisonIncomplete ? (
            <p className="text-xs text-text-secondary">
              Category changes use categories with complete exchange rates.
            </p>
          ) : review.usesConversion ? (
            <p className="text-xs text-text-secondary">
              Converted amounts use the latest available exchange rates.
            </p>
          ) : null}
          {!review.hasPreviousHistory || review.changes.length === 0 ? (
            <EmptyState
              message={
                !review.hasPreviousHistory
                  ? review.currentCount === 0
                    ? 'No expenses logged for this period.'
                    : 'Log expenses in the previous month to see what changed.'
                  : 'No category changes to show for this period.'
              }
            />
          ) : (
            <Card>
              <h2 className="mb-2 font-mono text-sm font-semibold text-text-primary">
                What changed
              </h2>
              {review.changes.map((change, i) => (
                <CategoryChange
                  key={change.id}
                  change={change}
                  month={month}
                  previousMonth={previousMonth}
                  personalRouteId={personalRouteId}
                  currency={baseCurrency}
                  open={i === 0}
                />
              ))}
            </Card>
          )}
          {review.currentCount > 0 && (
            <Card>
              <h2 className="mb-2 font-mono text-sm font-semibold text-text-primary">
                Spending activity
              </h2>
              <dl className="grid grid-cols-2 gap-3 text-sm">
                <div>
                  <dt className="text-text-secondary">Days without logged expenses</dt>
                  <dd className="font-mono font-semibold">{review.activity.daysWithoutExpenses}</dd>
                </div>
                {review.activity.biggest && review.unconverted.count === 0 && (
                  <div>
                    <dt className="text-text-secondary">Highest-spend day</dt>
                    <dd className="font-mono font-semibold">
                      Day {Number(review.activity.biggest.date.slice(8))} ·{' '}
                      {formatCurrency(review.activity.biggest.amount, baseCurrency)}
                    </dd>
                  </div>
                )}
              </dl>
            </Card>
          )}
          {difference !== null && review.recurringChange !== null && (
            <Card>
              <h2 className="mb-2 font-mono text-sm font-semibold text-text-primary">
                Recurring and one-off spending
              </h2>
              <dl className="grid grid-cols-2 gap-3 text-sm">
                <div>
                  <dt className="text-text-secondary">Recurring bills</dt>
                  <dd className="font-mono font-semibold">
                    {formatSpendingChange(review.recurringChange, baseCurrency)}
                  </dd>
                </div>
                <div>
                  <dt className="text-text-secondary">One-off expenses</dt>
                  <dd className="font-mono font-semibold">
                    {formatSpendingChange(difference - review.recurringChange, baseCurrency)}
                  </dd>
                </div>
              </dl>
            </Card>
          )}
        </>
      )}
    </ReportFrame>
  )
}
