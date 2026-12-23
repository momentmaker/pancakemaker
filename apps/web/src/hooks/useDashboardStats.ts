import { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import { useDatabase } from '../db/DatabaseContext.js'
import { useAppState } from './useAppState.js'
import { useSync } from '../sync/SyncContext.js'
import { useExchangeRates } from './useExchangeRates.js'
import { getDashboardExpenses, type DashboardExpenseRow } from '@pancakemaker/ledger/queries'
import { summarizeUnconverted, type UnconvertedSummary } from '../lib/currency.js'
import { cumulative, ghostCurve, projectMonthEnd } from '../lib/pace.js'
import { getRenewalRadar } from '../db/renewals.js'
import { getYearDailyTotals, type DailyTotalRow } from '../db/year.js'
import { addMonths, currentMonth, daysInMonth, localDateString } from '@pancakemaker/ledger/month'
import { comparableExpenses } from '../lib/monthly-review.js'
import { monthComparisonPeriod } from '../lib/reports.js'
import { yearMonthTotals } from '../lib/year.js'

export interface CategorySpend {
  id: string
  name: string
  color: string
  amount: number
  route: 'personal' | 'business'
  previousAmount: number | null
}

export interface BurnRate {
  oneTime: number
  monthly: number
  annualMonthly: number
  annualYearly: number
  total: number
}

export interface DashboardStats {
  totalExpenses: number
  totalAmount: number
  personalAmount: number
  businessAmount: number
  categoryBreakdown: CategorySpend[]
  prevMonthTotal: number | null
  dayBreakdown: { label: string; value: number }[]
  recentExpenses: DashboardExpenseRow[]
  biggestExpense: DashboardExpenseRow | null
  biggestByRoute: Record<'personal' | 'business', DashboardExpenseRow | null>
  burnRate: BurnRate
  daysElapsed: number
  projectedTotal: number | null
  unconverted: UnconvertedSummary
  paceCurve: number[]
  ghostCurve: number[] | null
  ghostLabel: string | null
}

const GHOST_MONTHS = 3

function describeGhost(monthsWithSpending: string[], lastMonth: string): string | null {
  if (monthsWithSpending.length >= 2) return 'your normal'
  if (monthsWithSpending.length === 0) return null
  if (monthsWithSpending[0] === lastMonth) return 'last month'
  const [year, m] = monthsWithSpending[0].split('-').map(Number)
  return new Date(year, m - 1).toLocaleDateString('en-US', { month: 'long' })
}

async function upcomingRecurringThisMonth(
  db: Parameters<typeof getRenewalRadar>[0],
  month: string,
  convert: (amount: number, currency: string) => number,
): Promise<number> {
  const now = new Date()
  if (month !== currentMonth(now)) return 0
  const today = localDateString(now)
  const radar = await getRenewalRadar(db, today, daysInMonth(month) - now.getDate())
  return radar.upcoming.reduce((sum, c) => sum + convert(c.totalInWindow, c.currency), 0)
}

function computeDaysElapsed(month: string, override?: number): number {
  if (override !== undefined) return override
  const now = new Date()
  const thisMonth = currentMonth(now)
  if (month === thisMonth) return now.getDate()
  if (month < thisMonth) return daysInMonth(month)
  return 0
}

function aggregateExpenses(
  expenses: DashboardExpenseRow[],
  personalRouteId: string,
  convert: (amount: number, currency: string) => number,
): Pick<
  DashboardStats,
  'totalAmount' | 'personalAmount' | 'businessAmount' | 'totalExpenses' | 'categoryBreakdown'
> {
  let personalAmount = 0
  let businessAmount = 0
  const categoryMap = new Map<string, CategorySpend>()

  for (const e of expenses) {
    const converted = convert(e.amount, e.currency)
    const route = e.route_id === personalRouteId ? 'personal' : 'business'
    if (route === 'personal') {
      personalAmount += converted
    } else {
      businessAmount += converted
    }

    const existing = categoryMap.get(e.category_id)
    if (existing) {
      existing.amount += converted
    } else {
      categoryMap.set(e.category_id, {
        id: e.category_id,
        name: e.category_name,
        color: e.category_color,
        amount: converted,
        route,
        previousAmount: null,
      })
    }
  }

  const categoryBreakdown = [...categoryMap.values()].sort((a, b) => b.amount - a.amount)

  return {
    totalExpenses: expenses.length,
    totalAmount: personalAmount + businessAmount,
    personalAmount,
    businessAmount,
    categoryBreakdown,
  }
}

function buildDayBreakdown(
  expenses: DashboardExpenseRow[],
  month: string,
  convert: (amount: number, currency: string) => number,
): { label: string; value: number }[] {
  const days = daysInMonth(month)
  const daySums = new Map<string, number>()

  for (const e of expenses) {
    const day = e.date.slice(8, 10)
    daySums.set(day, (daySums.get(day) ?? 0) + convert(e.amount, e.currency))
  }

  const result: { label: string; value: number }[] = []
  for (let d = 1; d <= days; d++) {
    const dayStr = String(d).padStart(2, '0')
    result.push({ label: String(d), value: daySums.get(dayStr) ?? 0 })
  }
  return result
}

function computeBurnRate(
  expenses: DashboardExpenseRow[],
  convert: (amount: number, currency: string) => number,
): BurnRate {
  let oneTime = 0
  let monthly = 0
  let annualYearly = 0

  for (const e of expenses) {
    const converted = convert(e.amount, e.currency)
    switch (e.panel_recurrence_type) {
      case 'monthly':
        monthly += converted
        break
      case 'annual':
        annualYearly += converted
        break
      default:
        oneTime += converted
        break
    }
  }

  const annualMonthly = Math.round(annualYearly / 12)
  return {
    oneTime,
    monthly,
    annualMonthly,
    annualYearly,
    total: oneTime + monthly + annualMonthly,
  }
}

export function useDashboardStats(month: string, daysElapsedOverride?: number) {
  const db = useDatabase()
  const { personalRouteId, businessRouteId, baseCurrency } = useAppState()
  const { dataVersion } = useSync()
  const { convert, canConvert } = useExchangeRates(baseCurrency)

  const [stats, setStats] = useState<DashboardStats | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const year = month.slice(0, 4)
  const today = localDateString()
  const yearCutoff = today.startsWith(year) ? today : `${year}-12-31`
  const [yearData, setYearData] = useState<{ year: string; rows: DailyTotalRow[] } | null>(null)
  const lastMonthRef = useRef('')
  const loadIdRef = useRef(0)

  const loadStats = useCallback(async () => {
    const loadId = ++loadIdRef.current
    const isNewMonth = month !== lastMonthRef.current
    if (isNewMonth) {
      setLoading(true)
      setStats(null)
    }
    setError(null)

    try {
      const ghostMonths = Array.from({ length: GHOST_MONTHS }, (_, i) => addMonths(month, -1 - i))
      const [byMonth, ...pastMonthsExpenses] = await Promise.all([
        getDashboardExpenses(db, personalRouteId, businessRouteId, month),
        ...ghostMonths.map((m) => getDashboardExpenses(db, personalRouteId, businessRouteId, m)),
      ])
      const throughDay = monthComparisonPeriod(month).throughDay
      const currentExpenses = comparableExpenses(byMonth, throughDay)
      const prevExpenses = comparableExpenses(pastMonthsExpenses[0], throughDay)

      const current = aggregateExpenses(currentExpenses, personalRouteId, convert)
      const previousCategories = new Map<string, number>()
      let prevTotal = 0
      for (const row of prevExpenses) {
        const amount = convert(row.amount, row.currency)
        prevTotal += amount
        previousCategories.set(
          row.category_id,
          (previousCategories.get(row.category_id) ?? 0) + amount,
        )
      }
      const routesWithHistory = new Set(pastMonthsExpenses[0].map(({ route_id }) => route_id))
      const missingRates = new Set(
        [...currentExpenses, ...prevExpenses]
          .filter(({ currency }) => !canConvert(currency))
          .map(({ category_id }) => category_id),
      )
      const thisMonth = currentMonth()
      for (const category of current.categoryBreakdown) {
        const routeId = category.route === 'personal' ? personalRouteId : businessRouteId
        if (
          month <= thisMonth &&
          routesWithHistory.has(routeId) &&
          !missingRates.has(category.id)
        ) {
          category.previousAmount = previousCategories.get(category.id) ?? 0
        }
      }

      const dayBreakdown = buildDayBreakdown(currentExpenses, month, convert)
      const burnRate = computeBurnRate(currentExpenses, convert)

      const elapsed = computeDaysElapsed(month, daysElapsedOverride)

      const days = daysInMonth(month)
      const recurringSpentSoFar = currentExpenses
        .filter((e) => e.panel_recurrence_type !== null)
        .reduce((sum, e) => sum + convert(e.amount, e.currency), 0)
      const projectedTotal = projectMonthEnd({
        spentSoFar: current.totalAmount,
        recurringSpentSoFar,
        upcomingRecurring: await upcomingRecurringThisMonth(db, month, convert),
        daysElapsed: elapsed,
        daysInMonth: days,
      })

      const pastWithSpending = ghostMonths
        .map((m, i) => ({ month: m, expenses: pastMonthsExpenses[i] }))
        .filter((p) => p.expenses.length > 0)
      const pastCurves = pastWithSpending.map((p) =>
        cumulative(buildDayBreakdown(p.expenses, p.month, convert).map((d) => d.value)),
      )
      const ghost = ghostCurve(pastCurves, days)
      const ghostLabel = describeGhost(
        pastWithSpending.map((p) => p.month),
        ghostMonths[0],
      )
      const paceCurve = cumulative(dayBreakdown.map((d) => d.value)).slice(0, elapsed)

      const biggestByRoute: DashboardStats['biggestByRoute'] = { personal: null, business: null }
      const largest = { personal: 0, business: 0 }
      let biggestExpense: DashboardExpenseRow | null = null
      let biggestAmount = 0
      for (const expense of currentExpenses) {
        const amount = convert(expense.amount, expense.currency)
        const route = expense.route_id === personalRouteId ? 'personal' : 'business'
        if (amount > largest[route]) {
          biggestByRoute[route] = expense
          largest[route] = amount
        }
        if (amount > biggestAmount) {
          biggestExpense = expense
          biggestAmount = amount
        }
      }

      const recentExpenses = currentExpenses.slice(0, 10)

      if (loadId !== loadIdRef.current) return

      setStats({
        ...current,
        prevMonthTotal:
          month <= thisMonth &&
          pastMonthsExpenses[0].length > 0 &&
          [...currentExpenses, ...prevExpenses].every((row) => canConvert(row.currency))
            ? prevTotal
            : null,
        dayBreakdown,
        burnRate,
        recentExpenses,
        biggestExpense,
        biggestByRoute,
        daysElapsed: elapsed,
        projectedTotal,
        unconverted: summarizeUnconverted(currentExpenses, canConvert),
        paceCurve,
        ghostCurve: ghost,
        ghostLabel,
      })
    } catch (err) {
      if (loadId !== loadIdRef.current) return
      console.error('Failed to load dashboard stats:', err)
      setError(err instanceof Error ? err.message : 'Failed to load stats')
    } finally {
      if (loadId === loadIdRef.current) {
        setLoading(false)
        lastMonthRef.current = month
      }
    }
  }, [
    db,
    personalRouteId,
    businessRouteId,
    month,
    convert,
    canConvert,
    dataVersion,
    daysElapsedOverride,
  ])

  useEffect(() => {
    loadStats()
  }, [loadStats])

  useEffect(() => {
    let active = true
    getYearDailyTotals(db, personalRouteId, businessRouteId, year, yearCutoff)
      .then((rows) => {
        if (active) setYearData({ year, rows })
      })
      .catch(() => {
        if (active) setYearData(null)
      })
    return () => {
      active = false
    }
  }, [db, personalRouteId, businessRouteId, year, yearCutoff, dataVersion])

  const yearPreview = useMemo(() => {
    const days = new Map<string, number>()
    for (const row of yearData?.year === year ? yearData.rows : []) {
      days.set(row.date, (days.get(row.date) ?? 0) + convert(row.total, row.currency))
    }
    return yearMonthTotals(days)
  }, [yearData, year, convert])

  const reload = useCallback(() => loadStats(), [loadStats])

  return { stats, loading, error, reload, yearPreview }
}
