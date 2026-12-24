import { useEffect, useMemo, useState } from 'react'
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { ActivityCalendar, type CalendarDay } from '../components/ActivityCalendar'
import { AmountDisplay } from '../components/AmountDisplay'
import { Card } from '../components/Card'
import { CompareYearPicker } from '../components/CompareYearPicker'
import { EmptyState } from '../components/EmptyState'
import { PeriodPicker } from '../components/PeriodPicker'
import { ReportFrame, ReportSummary } from '../components/ReportFrame'
import { UnconvertedNote } from '../components/UnconvertedNote'
import { YearChanges } from '../components/YearChanges'
import { NextYear, PriceChanges } from '../components/YearRecurring'
import { percentText, YearComparisonNotes } from '../components/YearComparisonNotes'
import { useDatabase } from '../db/DatabaseContext'
import {
  getChargesOfYear,
  getYearPriceChanges,
  type YearCharges,
  type YearPriceChange,
} from '../db/renewals'
import {
  getExpenseYears,
  getFirstMonths,
  getYearCategoryTotals,
  getYearDailyTotals,
  getYearExpensePeaks,
  getYearExpenses,
  type DailyTotalRow,
  type YearCategoryTotalRow,
  type YearExpensePeak,
} from '../db/year'
import { useRoutePrefix } from '../demo/demo-context'
import { useAppState } from '../hooks/useAppState'
import { useBrowsingMonth } from '../hooks/useBrowsingMonth'
import { useExchangeRates } from '../hooks/useExchangeRates'
import { useMonthScrub } from '../hooks/useMonthScrub'
import { summarizeUnconverted } from '../lib/currency'
import { formatCurrency } from '@pancakemaker/ledger/format'
import { isMonth, localDateString } from '@pancakemaker/ledger/month'
import { reportMonthName, reportPath, reportRouteIds, reportScope } from '../lib/reports'
import {
  heatmapWeeks,
  intensityLevel,
  noSpendStats,
  yearDateAtCutoff,
  yearMonthTotals,
} from '../lib/year'
import { compareWithYear, type ReportRoute, type YearExpense } from '../lib/year-comparison'
import { useSync } from '../sync/SyncContext'

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const LEVEL_OPACITY = [0.06, 0.25, 0.45, 0.7, 1]

function monthAt(year: string, index: number) {
  return `${year}-${String(index + 1).padStart(2, '0')}`
}

interface YearData {
  key: string
  daily: DailyTotalRow[]
  categories: YearCategoryTotalRow[]
  peaks: YearExpensePeak[]
  expenses: YearExpense[]
  earlierYears: string[]
  comparison: { year: string; expenses: YearExpense[] } | null
  firstMonths: Partial<Record<ReportRoute, string>>
  priceChanges: YearPriceChange[]
  nextYear: YearCharges[] | null // only for the running year
}

/** The requested year if it can be chosen, or else the last one before. */
const chooseYear = (years: string[], requested: string | null): string | undefined =>
  years.find((year) => year === requested) ?? years[0]

export function YearView() {
  const { year: requestedYear } = useParams<{ year: string }>()
  const [params, setParams] = useSearchParams()
  const { search } = useLocation()
  const scope = reportScope(params.get('scope'))
  const today = localDateString()
  const thisMonth = today.slice(0, 7)
  const thisYear = thisMonth.slice(0, 4)
  const routeYear =
    requestedYear && isMonth(`${requestedYear}-01`) && requestedYear <= thisYear
      ? requestedYear
      : undefined
  const { month: browsingMonth, setMonth } = useBrowsingMonth(routeYear)
  const month = browsingMonth <= thisMonth ? browsingMonth : thisMonth
  const year = month.slice(0, 4)
  const previousYear = String(Number(year) - 1)
  const followingYear = String(Number(year) + 1)
  const partialYear = year === thisYear
  const cutoff = partialYear ? today : `${year}-12-31`
  const requestedComparison = params.get('vs')
  const navigate = useNavigate()
  const prefix = useRoutePrefix()
  const db = useDatabase()
  const { personalRouteId, businessRouteId, baseCurrency } = useAppState()
  const [firstRoute, secondRoute] = reportRouteIds(scope, personalRouteId, businessRouteId)
  const { dataVersion } = useSync()
  const { convert, canConvert } = useExchangeRates(baseCurrency)

  function selectYear(nextYear: string, monthNumber = month.slice(5)) {
    const next = `${nextYear}-${monthNumber}`
    if (isMonth(next) && nextYear <= thisYear) {
      navigate(reportPath(prefix, 'year', next <= thisMonth ? next : thisMonth, scope))
    }
  }
  useMonthScrub((delta) => selectYear(String(Number(year) + delta)))

  const viewKey = cutoff + '/' + firstRoute + '/' + secondRoute
  const [data, setData] = useState<YearData | null>(null)
  const [failedKey, setFailedKey] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    setFailedKey(null)
    async function load(): Promise<YearData> {
      const years = await getExpenseYears(db, firstRoute, secondRoute)
      const earlierYears = years.filter((value) => value < year)
      const compareYear = chooseYear(earlierYears, requestedComparison)
      const expensesOf = (of: string): Promise<YearExpense[]> =>
        getYearExpenses(db, firstRoute, secondRoute, of, yearDateAtCutoff(of, cutoff))
      return {
        key: viewKey,
        daily: await getYearDailyTotals(db, firstRoute, secondRoute, year, cutoff),
        categories: await getYearCategoryTotals(db, firstRoute, secondRoute, year, cutoff),
        peaks: await getYearExpensePeaks(db, firstRoute, secondRoute, year, cutoff),
        expenses: await expensesOf(year),
        earlierYears,
        comparison: compareYear
          ? { year: compareYear, expenses: await expensesOf(compareYear) }
          : null,
        firstMonths: await getFirstMonths(db, firstRoute, secondRoute),
        priceChanges: await getYearPriceChanges(db, [firstRoute, secondRoute], year),
        nextYear: partialYear
          ? await getChargesOfYear(db, [firstRoute, secondRoute], followingYear)
          : null,
      }
    }
    load()
      .then((loaded) => {
        if (active) setData(loaded)
      })
      .catch(() => {
        if (active) setFailedKey(viewKey)
      })
    return () => {
      active = false
    }
  }, [db, firstRoute, secondRoute, year, cutoff, requestedComparison, viewKey, dataVersion])

  const stats = useMemo(() => {
    if (data?.key !== viewKey) return null
    const days = new Map<string, CalendarDay>()
    const spentByDay = new Map<string, number>()
    const loggedDays = new Map<string, number>()
    for (const row of data.daily) {
      const day = days.get(row.date) ?? { amount: 0, count: 0, missingRates: false }
      day.amount += convert(row.total, row.currency)
      day.count += row.count
      day.missingRates ||= !canConvert(row.currency)
      days.set(row.date, day)
      spentByDay.set(row.date, day.amount)
      loggedDays.set(row.date, day.count)
    }
    const months = yearMonthTotals(spentByDay)
    const total = months.reduce((sum, amount) => sum + amount, 0)
    const unconverted = summarizeUnconverted(data.daily, canConvert)
    const comparison =
      data.comparison &&
      compareWithYear({
        expenses: { earlier: data.comparison.expenses, later: data.expenses },
        years: { earlier: data.comparison.year, later: year },
        convert,
        canConvert,
      })
    const categories = new Map<
      string,
      { id: string; name: string; color: string; route: string; amount: number }
    >()
    for (const row of data.categories) {
      const category = categories.get(row.category_id) ?? {
        id: row.category_id,
        name: row.name,
        color: row.color,
        route: row.route_type,
        amount: 0,
      }
      category.amount += convert(row.total, row.currency)
      categories.set(row.category_id, category)
    }
    const peak = data.peaks
      .filter(({ currency }) => canConvert(currency))
      .sort((a, b) => convert(b.amount, b.currency) - convert(a.amount, a.currency))[0]
    return {
      total,
      months,
      days,
      spentByDay,
      unconverted,
      comparison,
      peak,
      maxDay: Math.max(0, ...spentByDay.values()),
      topCategories: [...categories.values()]
        .filter(({ amount }) => amount > 0)
        .sort((a, b) => b.amount - a.amount)
        .slice(0, 8),
      streaks: noSpendStats(year, loggedDays, cutoff),
      usesConversion: [...data.expenses, ...(data.comparison?.expenses ?? [])].some(
        ({ currency }) => currency !== baseCurrency && canConvert(currency),
      ),
    }
  }, [data, viewKey, cutoff, year, baseCurrency, convert, canConvert])
  const compareYear = data?.comparison?.year
  const comparison = stats?.comparison ?? null
  const percent = comparison?.percent ?? null
  const earlierMonths = comparison?.earlierMonths ?? null
  const maxMonth = Math.max(0, ...(stats?.months ?? []), ...(earlierMonths ?? []))
  const canShowChanges =
    comparison !== null &&
    comparison.compared.length > 0 &&
    (comparison.categories.length > 0 || comparison.unconverted.length === 0)
  const barHeight = (amount: number): number =>
    Math.max(3, maxMonth > 0 ? (amount / maxMonth) * 54 : 0)
  const activeMonth = Number(month.slice(5)) - 1
  const cutoffLabel = new Date(cutoff + 'T12:00:00').toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
  })
  const previousCutoffLabel = new Date(
    yearDateAtCutoff(compareYear ?? year, cutoff) + 'T12:00:00',
  ).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
  const yearContext = !partialYear
    ? year
    : percent === null
      ? `Through ${cutoffLabel}`
      : cutoffLabel === previousCutoffLabel
        ? `Through ${cutoffLabel} in both years`
        : `Through ${cutoffLabel} vs ${previousCutoffLabel}`

  function setParam(name: 'vs' | 'scope', value: string): void {
    const next = new URLSearchParams(params)
    next.set(name, value)
    setParams(next, { replace: true, preventScrollReset: true })
  }

  return (
    <ReportFrame
      title="Yearly review"
      period="year"
      month={month}
      scope={scope}
      picker={
        <PeriodPicker
          unit="year"
          label={year}
          previous={() => selectYear(previousYear)}
          next={() => selectYear(followingYear)}
          previousDisabled={year === '1900'}
          nextDisabled={partialYear}
          goToCurrent={partialYear ? undefined : () => selectYear(thisYear, thisMonth.slice(5))}
          wide
        />
      }
    >
      {failedKey === viewKey ? (
        <p role="alert" className="text-sm text-red-400">
          Couldn’t load this review. Try choosing another year.
        </p>
      ) : !stats ? (
        <p role="status" className="text-sm text-text-secondary">
          Loading review…
        </p>
      ) : (
        <>
          <ReportSummary
            label={partialYear ? 'Spent so far' : 'Total logged'}
            amount={stats.total}
            currency={baseCurrency}
            context={yearContext}
            change={
              comparison && compareYear && percent !== null
                ? { text: percentText(comparison, compareYear), direction: percent }
                : undefined
            }
            footer={
              data && data.earlierYears.length > 1 ? (
                <CompareYearPicker
                  years={data.earlierYears}
                  year={chooseYear(data.earlierYears, requestedComparison)!}
                  onChange={(value) => setParam('vs', value)}
                />
              ) : undefined
            }
          />
          <UnconvertedNote summary={stats.unconverted} />
          {comparison && compareYear && data && stats.days.size > 0 && (
            <YearComparisonNotes
              comparison={comparison}
              year={compareYear}
              through={partialYear ? cutoffLabel : null}
              firstMonths={data.firstMonths}
              onShowOnly={(route) => setParam('scope', route)}
            />
          )}
          {stats.usesConversion && (
            <p className="text-xs text-text-secondary">
              Converted amounts use the latest available exchange rates.
            </p>
          )}
          {stats.days.size === 0 ? (
            <EmptyState message="No expenses logged for this year." />
          ) : (
            <>
              {prefix === '' && (
                <>
                  <Link
                    data-fhint
                    to={{ pathname: `/year/${year}/pancakes`, search }}
                    className="flex items-center justify-between rounded-lg border border-border-dim bg-bg-card p-4 text-sm hover:text-neon-cyan"
                  >
                    <span>{year} in pancakes: a short look back</span>
                    <span aria-hidden="true">→</span>
                  </Link>
                  <Link
                    data-fhint
                    to={`/year/${year}/close`}
                    className="flex items-center justify-between rounded-lg border border-border-dim bg-bg-card p-4 text-sm hover:text-neon-cyan"
                  >
                    <span>Close {year}: what is left before your taxes</span>
                    <span aria-hidden="true">→</span>
                  </Link>
                </>
              )}
              <Card>
                <h2 className="font-mono text-sm font-semibold text-text-primary">
                  Spending by month
                </h2>
                <div
                  role="group"
                  aria-label="Select a month"
                  className="mt-3 grid grid-cols-12 gap-1 max-[350px]:grid-cols-6"
                >
                  {stats.months.map((amount, index) => {
                    const value = monthAt(year, index)
                    const isActive = value === month
                    return (
                      <button
                        key={value}
                        type="button"
                        disabled={value > thisMonth}
                        aria-pressed={isActive}
                        aria-label={[
                          `${reportMonthName(value)}, ${formatCurrency(amount, baseCurrency)}`,
                          ...(earlierMonths
                            ? [
                                `${compareYear}: ${formatCurrency(earlierMonths[index], baseCurrency)}`,
                              ]
                            : []),
                        ].join(', ')}
                        onClick={() => setMonth(value)}
                        className="flex min-h-20 min-w-0 flex-col items-center justify-end gap-1 rounded-md px-0.5 pb-1 font-mono text-[10px] text-text-secondary hover:bg-bg-elevated aria-pressed:bg-neon-cyan/12 aria-pressed:text-neon-cyan disabled:text-text-muted"
                      >
                        <span
                          aria-hidden="true"
                          className="flex w-3/5 max-w-8 items-end justify-center gap-0.5"
                        >
                          {earlierMonths && (
                            <span
                              className="flex-1 rounded-t-sm bg-text-muted/60"
                              style={{ height: barHeight(earlierMonths[index]) }}
                            />
                          )}
                          <span
                            className={`flex-1 rounded-t-sm ${value > thisMonth ? 'bg-border-dim' : isActive ? 'bg-neon-cyan' : 'bg-neon-cyan/45'}`}
                            style={{ height: barHeight(amount) }}
                          />
                        </span>
                        {MONTHS[index]}
                      </button>
                    )
                  })}
                </div>
                <div className="mt-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-border-dim pt-3">
                  <div>
                    <p className="text-xs text-text-secondary">
                      {reportMonthName(month)}
                      {month === thisMonth ? ' so far' : ''}
                    </p>
                    <AmountDisplay amount={stats.months[activeMonth]} currency={baseCurrency} />
                    {earlierMonths && (
                      <p className="mt-0.5 text-xs text-text-secondary">
                        {compareYear}: {formatCurrency(earlierMonths[activeMonth], baseCurrency)}
                      </p>
                    )}
                  </div>
                  <Link
                    data-fhint
                    to={reportPath(prefix, 'month', month, scope)}
                    className="inline-flex min-h-10 items-center font-mono text-xs font-medium text-neon-cyan hover:underline"
                  >
                    Review {reportMonthName(month)} →
                  </Link>
                </div>
              </Card>
              {canShowChanges && compareYear && (
                <YearChanges
                  key={`${viewKey}/${compareYear}`}
                  changes={comparison.categories}
                  years={{ earlier: compareYear, later: year }}
                  currency={baseCurrency}
                />
              )}
              <PriceChanges
                key={`prices/${viewKey}`}
                changes={data?.priceChanges ?? []}
                currency={baseCurrency}
                convert={convert}
                canConvert={canConvert}
              />
              {data?.nextYear && (
                <NextYear
                  key={`next/${viewKey}`}
                  year={followingYear}
                  charges={data.nextYear}
                  currency={baseCurrency}
                  convert={convert}
                  canConvert={canConvert}
                />
              )}
              <ActivityCalendar
                month={month}
                throughDate={cutoff}
                days={stats.days}
                currency={baseCurrency}
                footer={
                  <p className="text-xs text-text-secondary">
                    <strong className="text-text-primary">{stats.streaks.noSpendDays}</strong> days
                    with no expenses logged this year · Longest streak {stats.streaks.longestStreak}{' '}
                    {stats.streaks.longestStreak === 1 ? 'day' : 'days'}
                  </p>
                }
              />
              {stats.peak && (
                <Card>
                  <h2 className="mb-2 font-mono text-sm font-semibold text-neon-amber">
                    Biggest Pancake
                  </h2>
                  <Link
                    to={`${prefix}/${stats.peak.route_type}/panel/${stats.peak.panel_id}?month=${stats.peak.date.slice(0, 7)}`}
                    className="flex flex-wrap items-baseline justify-between gap-2 hover:text-neon-cyan"
                  >
                    <span className="min-w-0 wrap-break-word">
                      {stats.peak.description || stats.peak.category_name}
                      <small className="block text-xs capitalize text-text-secondary">
                        {reportMonthName(stats.peak.date.slice(0, 7))} · {stats.peak.route_type}
                      </small>
                    </span>
                    <AmountDisplay amount={stats.peak.amount} currency={stats.peak.currency} />
                  </Link>
                </Card>
              )}
              {stats.topCategories.length > 0 && (
                <Card>
                  <h2 className="mb-3 font-mono text-sm font-semibold text-text-primary">
                    Top categories
                  </h2>
                  <ul className="space-y-3">
                    {stats.topCategories.map((category) => (
                      <li key={category.id}>
                        <div className="flex items-baseline justify-between gap-2 text-sm">
                          <span className="min-w-0 wrap-break-word">
                            {category.name}{' '}
                            <span className="ml-1 text-xs capitalize text-text-secondary">
                              {category.route}
                            </span>
                          </span>
                          <AmountDisplay
                            amount={category.amount}
                            currency={baseCurrency}
                            size="sm"
                          />
                        </div>
                        <div
                          className="mt-1 h-1.5 overflow-hidden rounded-full bg-bg-primary/50"
                          aria-hidden="true"
                        >
                          <div
                            className="h-full rounded-full"
                            style={{
                              width: `${stats.total > 0 ? (category.amount / stats.total) * 100 : 0}%`,
                              backgroundColor: category.color,
                              opacity: 0.75,
                            }}
                          />
                        </div>
                      </li>
                    ))}
                  </ul>
                </Card>
              )}
              <details className="hidden rounded-lg border border-border-dim bg-bg-card p-4 md:block">
                <summary className="cursor-pointer font-mono text-sm font-semibold text-text-primary">
                  Full-year activity
                </summary>
                <div className="mt-3 overflow-x-auto">
                  <div
                    className="flex gap-[3px]"
                    role="img"
                    aria-label={`Daily spending in ${year}`}
                  >
                    {heatmapWeeks(year, stats.spentByDay).map((week, i) => (
                      <div key={i} className="flex shrink-0 flex-col gap-[3px]">
                        {week.map((day, d) =>
                          day && day.date <= cutoff ? (
                            <div
                              key={d}
                              title={`${day.date}: ${formatCurrency(day.value, baseCurrency)}`}
                              className="size-2.5 rounded-sm bg-neon-cyan"
                              style={{
                                opacity: LEVEL_OPACITY[intensityLevel(day.value, stats.maxDay)],
                              }}
                            />
                          ) : (
                            <div key={d} className="size-2.5" />
                          ),
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              </details>
            </>
          )}
        </>
      )}
    </ReportFrame>
  )
}
