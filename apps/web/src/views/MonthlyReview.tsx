import { useEffect, useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { AmountDisplay } from '../components/AmountDisplay'
import { Card } from '../components/Card'
import { EmptyState } from '../components/EmptyState'
import { MonthPicker } from '../components/MonthPicker'
import { UnconvertedNote } from '../components/UnconvertedNote'
import { useDatabase } from '../db/DatabaseContext'
import { getDashboardExpenses, type DashboardExpenseRow } from '../db/queries'
import { useRoutePrefix } from '../demo/demo-context'
import { useAppState } from '../hooks/useAppState'
import { useExchangeRates } from '../hooks/useExchangeRates'
import { useMonthScrub } from '../hooks/useMonthScrub'
import { summarizeUnconverted } from '../lib/currency'
import { addMonths } from '../lib/month'
import { comparableExpenses, compareMonthlySpending } from '../lib/monthly-review'
import { useSync } from '../sync/SyncContext'

function periodLabel(month: string) {
  return new Date(`${month}-01T00:00:00Z`).toLocaleDateString('en-US', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  })
}

export function MonthlyReview() {
  const prefix = useRoutePrefix()
  const [params, setParams] = useSearchParams()
  const now = new Date()
  const thisMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`
  const requestedMonth = params.get('month') ?? thisMonth
  const month =
    /^(?:19\d{2}|[2-9]\d{3})-(?:0[1-9]|1[0-2])$/.test(requestedMonth) && requestedMonth <= thisMonth
      ? requestedMonth
      : thisMonth
  const previousMonth = addMonths(month, -1)
  const throughDay = month === thisMonth ? now.getDate() : null
  const selectMonth = (value: string) => {
    if (value <= thisMonth && value >= '1900-01') setParams({ month: value }, { replace: true })
  }
  useMonthScrub((delta) => selectMonth(addMonths(month, delta)))

  const db = useDatabase()
  const { personalRouteId, businessRouteId, baseCurrency } = useAppState()
  const { dataVersion } = useSync()
  const { convert, canConvert } = useExchangeRates(baseCurrency)
  const [data, setData] = useState<{
    month: string
    current: DashboardExpenseRow[]
    previous: DashboardExpenseRow[]
  } | null>(null)
  const [failedMonth, setFailedMonth] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    setFailedMonth(null)
    Promise.all([
      getDashboardExpenses(db, personalRouteId, businessRouteId, month),
      getDashboardExpenses(db, personalRouteId, businessRouteId, previousMonth),
    ])
      .then(([current, previous]) => {
        if (active) setData({ month, current, previous })
      })
      .catch(() => {
        if (active) setFailedMonth(month)
      })
    return () => {
      active = false
    }
  }, [db, personalRouteId, businessRouteId, month, previousMonth, dataVersion])

  const review = useMemo(() => {
    if (data?.month !== month) return null
    const current = comparableExpenses(data.current, throughDay)
    const previous = comparableExpenses(data.previous, throughDay)
    const unconverted = [...current, ...previous].filter(({ currency }) => !canConvert(currency))
    const partialCategories = new Set(unconverted.map(({ category_id }) => category_id))
    return {
      hasPreviousHistory: data.previous.length > 0,
      usesConversion: [...current, ...previous].some(
        ({ currency }) => currency !== baseCurrency && canConvert(currency),
      ),
      unconverted: summarizeUnconverted(unconverted, canConvert),
      changes: compareMonthlySpending(
        current.filter(({ category_id }) => !partialCategories.has(category_id)),
        previous.filter(({ category_id }) => !partialCategories.has(category_id)),
        convert,
      ),
    }
  }, [data, month, throughDay, baseCurrency, canConvert, convert])

  return (
    <div>
      <Link to={`${prefix}/`} className="font-mono text-xs text-text-muted hover:text-neon-cyan">
        ← Dashboard
      </Link>
      <h1 className="mt-2 font-mono text-2xl font-bold text-neon-cyan">Monthly review</h1>
      <div className="my-4">
        <MonthPicker month={month} onChange={selectMonth} nextDisabled={month === thisMonth} />
      </div>
      {failedMonth === month ? (
        <p role="alert" className="text-sm text-red-400">
          Couldn’t load this review. Try choosing another month.
        </p>
      ) : !review ? (
        <p role="status" className="text-sm text-text-muted">
          Loading review…
        </p>
      ) : (
        <>
          <p className="text-sm text-text-muted">
            Compared with {periodLabel(previousMonth)}
            {throughDay === null
              ? '.'
              : ` through day ${throughDay}, or month end for a shorter month.`}
          </p>
          {review.usesConversion && (
            <p className="mt-1 text-xs text-text-muted">
              Converted amounts use the latest available exchange rates.
            </p>
          )}
          {review.unconverted.count > 0 && (
            <>
              <UnconvertedNote summary={review.unconverted} />
              <p className="mt-1 text-xs text-text-muted">
                Categories with missing rates are excluded from the comparison.
              </p>
            </>
          )}
          <div className="mt-4 space-y-3">
            {!review.hasPreviousHistory ? (
              <EmptyState message="Log expenses in the previous month to see what changed." />
            ) : review.changes.length === 0 ? (
              <EmptyState
                message={
                  review.unconverted.count > 0
                    ? 'No changes to show for categories with complete exchange rates.'
                    : 'No changes in logged category totals for this period.'
                }
              />
            ) : (
              review.changes.map(({ id, label, current, previous, difference, driver }) => (
                <Card key={id}>
                  <details>
                    <summary className="cursor-pointer text-text-primary">
                      <span className="mb-1 block text-xs text-text-muted">
                        {(current.expenses[0] ?? previous.expenses[0]).route_id === personalRouteId
                          ? 'Personal'
                          : 'Business'}
                      </span>
                      <strong>{label}</strong> was{' '}
                      <AmountDisplay
                        amount={Math.abs(difference)}
                        currency={baseCurrency}
                        size="sm"
                      />{' '}
                      {difference > 0 ? 'higher' : 'lower'}
                      {driver && (
                        <span className="mt-1 block break-words text-sm text-text-muted">
                          <AmountDisplay
                            amount={Math.abs(driver.difference)}
                            currency={baseCurrency}
                            size="sm"
                          />{' '}
                          {driver.difference > 0 ? 'more' : 'less'} for {driver.description}
                        </span>
                      )}
                    </summary>
                    <div className="mt-4 grid gap-4 sm:grid-cols-2">
                      {(
                        [
                          [month, current],
                          [previousMonth, previous],
                        ] as const
                      ).map(([period, group]) => (
                        <section key={period}>
                          <h2 className="flex items-center justify-between gap-2 text-sm font-medium text-text-secondary">
                            {periodLabel(period)}
                            <AmountDisplay amount={group.total} currency={baseCurrency} size="sm" />
                          </h2>
                          {group.expenses.length === 0 && (
                            <p className="mt-2 text-sm text-text-muted">No logged expenses</p>
                          )}
                          <ul className="mt-2 space-y-2">
                            {group.expenses.map((row, index) => (
                              <li
                                key={index}
                                className="flex items-start justify-between gap-2 border-t border-border-dim pt-2 text-sm"
                              >
                                <span className="min-w-0 break-words">
                                  {row.description || row.category_name}
                                  <small className="block text-text-muted">
                                    {row.date} · {row.panel_name}
                                  </small>
                                </span>
                                <AmountDisplay
                                  amount={row.amount}
                                  currency={row.currency}
                                  size="sm"
                                />
                              </li>
                            ))}
                          </ul>
                        </section>
                      ))}
                    </div>
                  </details>
                </Card>
              ))
            )}
          </div>
        </>
      )}
    </div>
  )
}
