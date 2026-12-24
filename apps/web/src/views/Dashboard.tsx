import { useState, useEffect, useMemo, useCallback } from 'react'
import { Link } from 'react-router-dom'
import { useAppState } from '../hooks/useAppState'
import { useDatabase } from '../db/DatabaseContext'
import { useSync } from '../sync/SyncContext'
import { useRoutePrefix } from '../demo/demo-context'
import { useCapture } from '../hooks/useCapture'
import { saveNewExpense, type NewExpenseInput } from '@pancakemaker/ledger/save-expense'
import { useDashboardStats, type BurnRate } from '../hooks/useDashboardStats'
import { useBrowsingMonth } from '../hooks/useBrowsingMonth'
import { useMonthScrub } from '../hooks/useMonthScrub'
import { addMonths, currentMonth } from '@pancakemaker/ledger/month'
import { formatSpendingChange } from '@pancakemaker/ledger/format'
import { monthComparisonPeriod, reportMonthName, reportPath } from '../lib/reports'
import {
  getPanelsByRoute,
  getCategoriesByRoute,
  type PanelRow,
  type CategoryRow,
} from '@pancakemaker/ledger/queries'
import { Card } from '../components/Card'
import { AmountDisplay } from '../components/AmountDisplay'
import { MonthPicker } from '../components/MonthPicker'
import { PancakeStackCard } from '../components/PancakeStackCard'
import { SparkBars } from '../components/SparkBars'
import type { DashboardExpenseRow } from '@pancakemaker/ledger/queries'
import { ExpensePreviewRow } from '../components/ExpensePreviewRow'
import { QuickAdd } from '../components/QuickAdd'
import { UnconvertedNote } from '../components/UnconvertedNote'
import { Button } from '../components/Button'
import { PancakesCard } from '../components/PancakesCard'
import { CloseYearCard } from '../components/CloseYearCard'
import { ComingUpCard } from '../components/ComingUpCard'
import { ReceiptsToReviewCard } from '../components/ReceiptsToReviewCard'
import { SpendingPaceCard } from '../components/SpendingPaceCard'
import { ReportSummary } from '../components/ReportFrame'

function getGreeting(): { line1: string; line2: string } {
  const hour = new Date().getHours()
  if (hour >= 5 && hour < 12)
    return {
      line1: 'Rise & shine!',
      line2: 'Fresh pancakes on the griddle.',
    }
  if (hour >= 12 && hour < 17)
    return {
      line1: 'Afternoon check-in.',
      line2: "How's the stack looking?",
    }
  if (hour >= 17 && hour < 21)
    return {
      line1: 'Evening review time.',
      line2: "Let's see today's stack.",
    }
  return {
    line1: 'Late night pancaking?',
    line2: "We won't judge.",
  }
}

function getSpendingLevel(cents: number): { label: string; color: string } {
  const dollars = cents / 100
  if (dollars === 0) return { label: 'Your plate is clean!', color: 'text-text-muted' }
  if (dollars <= 50) return { label: 'Just a nibble', color: 'text-neon-lime' }
  if (dollars <= 200) return { label: 'Short stack', color: 'text-neon-cyan' }
  if (dollars <= 500) return { label: 'Full stack', color: 'text-neon-amber' }
  if (dollars <= 1000) return { label: 'Tall stack!', color: 'text-neon-orange' }
  return { label: 'Grand slam!', color: 'text-neon-magenta' }
}

function HeroPancake() {
  return (
    <svg
      width="80"
      height="80"
      viewBox="0 0 512 512"
      fill="none"
      aria-hidden="true"
      className="size-14 shrink-0 sm:size-20"
    >
      <defs>
        <linearGradient id="hero-cyan" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#00ffcc" stopOpacity="0.9" />
          <stop offset="100%" stopColor="#00ccaa" stopOpacity="0.7" />
        </linearGradient>
        <linearGradient id="hero-magenta" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#ff6b9d" stopOpacity="0.9" />
          <stop offset="100%" stopColor="#cc4477" stopOpacity="0.7" />
        </linearGradient>
        <linearGradient id="hero-amber" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#fbbf24" stopOpacity="0.9" />
          <stop offset="100%" stopColor="#d49a10" stopOpacity="0.7" />
        </linearGradient>
        <linearGradient id="hero-violet" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#c084fc" stopOpacity="0.9" />
          <stop offset="100%" stopColor="#9955dd" stopOpacity="0.7" />
        </linearGradient>
        <linearGradient id="hero-lime" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#a3e635" stopOpacity="0.9" />
          <stop offset="100%" stopColor="#7dbb18" stopOpacity="0.7" />
        </linearGradient>
        <linearGradient id="hero-syrup" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#00ffcc" stopOpacity="0.6" />
          <stop offset="100%" stopColor="#00ffcc" stopOpacity="0.15" />
        </linearGradient>
        <filter id="hero-glow" x="-20%" y="-20%" width="140%" height="140%">
          <feGaussianBlur in="SourceGraphic" stdDeviation="6" result="blur" />
          <feComposite in="SourceGraphic" in2="blur" operator="over" />
        </filter>
        <filter id="hero-soft" x="-30%" y="-30%" width="160%" height="160%">
          <feGaussianBlur in="SourceGraphic" stdDeviation="12" result="blur" />
          <feComposite in="SourceGraphic" in2="blur" operator="over" />
        </filter>
        <filter id="hero-outer" x="-50%" y="-50%" width="200%" height="200%">
          <feGaussianBlur in="SourceAlpha" stdDeviation="16" result="blur" />
          <feFlood floodColor="#00ffcc" floodOpacity="0.3" result="color" />
          <feComposite in="color" in2="blur" operator="in" result="glow" />
          <feMerge>
            <feMergeNode in="glow" />
            <feMergeNode in="SourceGraphic" />
          </feMerge>
        </filter>
      </defs>

      <ellipse cx="256" cy="380" rx="160" ry="40" fill="#00ffcc" opacity="0.06" />
      <ellipse cx="256" cy="380" rx="120" ry="28" fill="#00ffcc" opacity="0.08" />
      <ellipse cx="256" cy="370" rx="150" ry="26" fill="#1a1a2e" opacity="0.8" />

      <g filter="url(#hero-glow)">
        <ellipse cx="256" cy="340" rx="138" ry="36" fill="#12121a" />
        <ellipse cx="256" cy="340" rx="138" ry="36" fill="url(#hero-amber)" opacity="0.35" />
        <ellipse
          cx="256"
          cy="340"
          rx="138"
          ry="36"
          fill="none"
          stroke="#fbbf24"
          strokeWidth="1.5"
          opacity="0.8"
        />
      </g>
      <g filter="url(#hero-glow)">
        <ellipse cx="256" cy="298" rx="132" ry="34" fill="#12121a" />
        <ellipse cx="256" cy="298" rx="132" ry="34" fill="url(#hero-violet)" opacity="0.35" />
        <ellipse
          cx="256"
          cy="298"
          rx="132"
          ry="34"
          fill="none"
          stroke="#c084fc"
          strokeWidth="1.5"
          opacity="0.8"
        />
      </g>
      <g filter="url(#hero-glow)">
        <ellipse cx="256" cy="256" rx="126" ry="32" fill="#12121a" />
        <ellipse cx="256" cy="256" rx="126" ry="32" fill="url(#hero-magenta)" opacity="0.35" />
        <ellipse
          cx="256"
          cy="256"
          rx="126"
          ry="32"
          fill="none"
          stroke="#ff6b9d"
          strokeWidth="1.5"
          opacity="0.8"
        />
      </g>
      <g filter="url(#hero-glow)">
        <ellipse cx="256" cy="214" rx="120" ry="30" fill="#12121a" />
        <ellipse cx="256" cy="214" rx="120" ry="30" fill="url(#hero-lime)" opacity="0.35" />
        <ellipse
          cx="256"
          cy="214"
          rx="120"
          ry="30"
          fill="none"
          stroke="#a3e635"
          strokeWidth="1.5"
          opacity="0.8"
        />
      </g>
      <g filter="url(#hero-soft)">
        <ellipse cx="256" cy="172" rx="114" ry="28" fill="#12121a" />
        <ellipse cx="256" cy="172" rx="114" ry="28" fill="url(#hero-cyan)" opacity="0.4" />
        <ellipse
          cx="256"
          cy="172"
          rx="114"
          ry="28"
          fill="none"
          stroke="#00ffcc"
          strokeWidth="2"
          opacity="0.9"
        />
      </g>

      <path
        d="M168 185 Q162 220 170 260 Q174 280 166 300"
        stroke="url(#hero-syrup)"
        strokeWidth="6"
        strokeLinecap="round"
        fill="none"
        filter="url(#hero-glow)"
      />
      <path
        d="M338 190 Q348 230 340 265 Q336 280 342 310 Q346 330 340 345"
        stroke="url(#hero-syrup)"
        strokeWidth="5"
        strokeLinecap="round"
        fill="none"
        filter="url(#hero-glow)"
      />
      <path
        d="M306 178 Q312 200 308 220"
        stroke="url(#hero-syrup)"
        strokeWidth="4"
        strokeLinecap="round"
        fill="none"
        filter="url(#hero-glow)"
      />

      <g filter="url(#hero-outer)">
        <rect x="236" y="148" width="40" height="12" rx="3" fill="#12121a" />
        <rect x="236" y="148" width="40" height="12" rx="3" fill="#00ffcc" opacity="0.25" />
        <rect
          x="236"
          y="148"
          width="40"
          height="12"
          rx="3"
          fill="none"
          stroke="#00ffcc"
          strokeWidth="1.5"
          opacity="0.7"
        />
      </g>
    </svg>
  )
}

const BURN_SEGMENTS: {
  key: keyof Pick<BurnRate, 'oneTime' | 'monthly' | 'annualMonthly'>
  label: string
  color: string
}[] = [
  { key: 'oneTime', label: 'One-time', color: '#00ffcc' },
  { key: 'monthly', label: 'Monthly', color: '#c084fc' },
  { key: 'annualMonthly', label: 'Annual/mo', color: '#fbbf24' },
]

function BurnRateCard({ burnRate, currency }: { burnRate: BurnRate; currency: string }) {
  const segments = BURN_SEGMENTS.filter((s) => burnRate[s.key] > 0)

  return (
    <Card className="mt-6">
      <div className="flex items-baseline justify-between">
        <h2 className="font-mono text-sm font-semibold text-text-secondary">Monthly Burn Rate</h2>
        <AmountDisplay amount={burnRate.total} currency={currency} size="md" />
      </div>

      {segments.length > 1 && (
        <div className="mt-3 flex h-2.5 overflow-hidden rounded-full">
          {segments.map((s) => (
            <div
              key={s.key}
              className="transition-all duration-300"
              style={{
                width: `${(burnRate[s.key] / burnRate.total) * 100}%`,
                backgroundColor: s.color,
                opacity: 0.7,
              }}
            />
          ))}
        </div>
      )}

      <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1">
        {segments.map((s) => (
          <div key={s.key} className="flex items-center gap-1.5">
            <span
              className="inline-block h-1.5 w-1.5 rounded-full"
              style={{ backgroundColor: s.color }}
            />
            <span className="font-mono text-xs text-text-muted">{s.label}</span>
            <span className="font-mono text-xs text-text-secondary">
              <AmountDisplay amount={burnRate[s.key]} currency={currency} size="sm" />
            </span>
            {s.key === 'annualMonthly' && burnRate.annualYearly > 0 && (
              <span className="font-mono text-[10px] text-text-muted">
                (<AmountDisplay amount={burnRate.annualYearly} currency={currency} size="sm" />
                /yr)
              </span>
            )}
          </div>
        ))}
      </div>
    </Card>
  )
}

export function Dashboard() {
  const { userId, personalRouteId, businessRouteId, baseCurrency } = useAppState()
  const db = useDatabase()
  const { triggerSync, markPending } = useSync()
  const prefix = useRoutePrefix()
  const capture = useCapture()
  const { month, setMonth } = useBrowsingMonth()
  useMonthScrub((delta) => setMonth(addMonths(month, delta)))
  const { stats, loading, error, reload, yearPreview } = useDashboardStats(month)

  const [allPanels, setAllPanels] = useState<PanelRow[]>()
  const [allCategories, setAllCategories] = useState<CategoryRow[]>([])
  const [showQuickAdd, setShowQuickAdd] = useState(false)

  useEffect(() => {
    if (window.scrollY > 0) window.scrollTo(0, 0)
  }, [])

  useEffect(() => {
    async function loadPanelsAndCategories() {
      const [pPanels, bPanels, pCats, bCats] = await Promise.all([
        getPanelsByRoute(db, personalRouteId),
        getPanelsByRoute(db, businessRouteId),
        getCategoriesByRoute(db, personalRouteId),
        getCategoriesByRoute(db, businessRouteId),
      ])
      setAllPanels([...pPanels, ...bPanels])
      setAllCategories([...pCats, ...bCats])
    }
    loadPanelsAndCategories()
  }, [db, personalRouteId, businessRouteId])

  const handleAdd = useCallback(
    async (data: NewExpenseInput) => {
      await saveNewExpense(db, userId, data)
      markPending()
      triggerSync()
      reload()
    },
    [db, userId, markPending, triggerSync, reload],
  )

  const greeting = useMemo(getGreeting, [])
  const spendingLevel = stats ? getSpendingLevel(stats.totalAmount) : null

  const monthDifference =
    stats && stats.prevMonthTotal !== null ? stats.totalAmount - stats.prevMonthTotal : null
  const year = month.slice(0, 4)
  const reportMonth = month <= currentMonth() ? month : currentMonth()
  const maxYearMonth = Math.max(1, ...yearPreview)

  const hasSpending = stats?.dayBreakdown.some((d) => d.value > 0) ?? false
  const recentRow = (expense: DashboardExpenseRow) => (
    <ExpensePreviewRow
      key={expense.id}
      expense={expense}
      route={expense.route_id === personalRouteId ? 'personal' : 'business'}
    />
  )

  return (
    <div>
      {/* Hero greeting */}
      <div className="flex items-center gap-3 sm:gap-5">
        <HeroPancake />
        <div className="min-w-0 flex-1">
          <h1 className="font-mono text-2xl font-bold text-neon-cyan">{greeting.line1}</h1>
          <p className="mt-0.5 text-sm text-text-secondary">{greeting.line2}</p>
        </div>
        <div className="hidden sm:block">
          <Button onClick={() => setShowQuickAdd(true)} data-fhint>
            + Add
          </Button>
        </div>
      </div>

      <div className="mt-5 sm:max-w-xs">
        <MonthPicker month={month} onChange={setMonth} wide />
      </div>

      <ReceiptsToReviewCard />
      <PancakesCard />
      <CloseYearCard />

      {loading && !stats && (
        <div className="mt-8 flex justify-center py-8">
          <div className="h-6 w-6 animate-spin rounded-full border-2 border-neon-cyan border-t-transparent" />
        </div>
      )}

      {error && (
        <Card className="mt-8">
          <p className="font-mono text-sm text-neon-orange">
            Something went wrong loading your stats.
          </p>
          <p className="mt-1 font-mono text-xs text-text-muted">{error}</p>
        </Card>
      )}

      {stats && (
        <>
          {/* Stat cards */}
          <div className="mt-4 grid gap-3 md:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
            <ReportSummary
              label="Your Stack"
              amount={stats.totalAmount}
              currency={baseCurrency}
              context={monthDifference === null ? undefined : monthComparisonPeriod(month).label}
              change={
                monthDifference === null
                  ? undefined
                  : {
                      text: formatSpendingChange(monthDifference, baseCurrency),
                      direction: monthDifference,
                    }
              }
              footer={
                <>
                  <div className="flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-xs text-text-secondary">
                    <span>
                      {stats.totalExpenses} {stats.totalExpenses === 1 ? 'pancake' : 'pancakes'}
                    </span>
                    {spendingLevel && (
                      <span className={spendingLevel.color}>{spendingLevel.label}</span>
                    )}
                  </div>
                  <UnconvertedNote summary={stats.unconverted} />
                  <Link
                    to={reportPath(prefix, 'month', reportMonth)}
                    data-fhint
                    className="flex min-h-10 items-center justify-between gap-2 rounded-md font-mono text-sm font-medium text-neon-cyan hover:underline"
                  >
                    <span>Review {reportMonthName(reportMonth)}</span>
                    <span aria-hidden="true">→</span>
                  </Link>
                </>
              }
            />
            <div className="grid min-w-0 grid-cols-2 gap-3">
              {(
                [
                  {
                    name: 'Personal',
                    route: 'personal',
                    color: 'bg-neon-violet',
                    amount: stats.personalAmount,
                  },
                  {
                    name: 'Business',
                    route: 'business',
                    color: 'bg-neon-blue',
                    amount: stats.businessAmount,
                  },
                ] as const
              ).map(({ name, route, color, amount }) => (
                <Link
                  key={route}
                  to={`${prefix}/${route}?month=${month}`}
                  data-fhint
                  className="group min-w-0 rounded-lg"
                >
                  <Card className="h-full min-w-0 group-hover:border-border-glow">
                    <p className="flex items-center gap-2 font-mono text-xs text-text-secondary">
                      <span
                        aria-hidden="true"
                        className={`size-2 shrink-0 rounded-full ${color}`}
                      />
                      {name}
                    </p>
                    <p className="mt-1 wrap-break-word">
                      <AmountDisplay amount={amount} currency={baseCurrency} />
                    </p>
                    <p className="mt-1 text-xs text-text-secondary group-hover:text-neon-cyan">
                      View expenses <span aria-hidden="true">→</span>
                    </p>
                  </Card>
                </Link>
              ))}
            </div>
          </div>

          <ComingUpCard />
          {stats.recentExpenses.length > 0 && (
            <Card className="mt-4">
              <h2 className="mb-2 font-mono text-sm font-semibold text-text-primary">
                Recent expenses
              </h2>
              <div className="divide-y divide-border-dim">
                {stats.recentExpenses.slice(0, 3).map(recentRow)}
              </div>
              {stats.recentExpenses.length > 3 && (
                <details className="border-t border-border-dim">
                  <summary className="cursor-pointer rounded-md px-2 py-3 font-mono text-xs text-neon-cyan">
                    Show more expenses
                  </summary>
                  <div className="divide-y divide-border-dim">
                    {stats.recentExpenses.slice(3).map(recentRow)}
                  </div>
                </details>
              )}
            </Card>
          )}

          {/* Spending Pace */}
          {month === currentMonth() && stats.projectedTotal !== null && stats.totalAmount > 0 && (
            <SpendingPaceCard
              totalAmount={stats.totalAmount}
              projectedTotal={stats.projectedTotal}
              daysElapsed={stats.daysElapsed}
              daysInMonth={stats.dayBreakdown.length}
              currency={baseCurrency}
              paceCurve={stats.paceCurve}
              ghostCurve={stats.ghostCurve}
              ghostLabel={stats.ghostLabel}
            />
          )}

          <Link
            to={reportPath(prefix, 'year', reportMonth)}
            data-fhint
            className="group mt-4 block rounded-lg"
          >
            <Card className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 group-hover:border-border-glow">
              <div className="min-w-0">
                <h2 className="font-mono text-sm font-semibold text-text-primary">Yearly review</h2>
                <p className="mt-1 text-xs text-text-secondary">
                  Explore {reportMonth.slice(0, 4)}{' '}
                  <span aria-hidden="true" className="text-neon-cyan">
                    →
                  </span>
                </p>
              </div>
              {year === reportMonth.slice(0, 4) && yearPreview.some((value) => value > 0) && (
                <div
                  aria-hidden="true"
                  className="flex h-8 min-w-24 flex-1 items-end justify-end gap-1 sm:max-w-56"
                >
                  {yearPreview.map((value, i) => (
                    <span
                      key={i}
                      className={`w-1.5 rounded-t-sm sm:w-2.5 ${i === Number(reportMonth.slice(5)) - 1 ? 'bg-neon-cyan' : 'bg-neon-cyan/35'}`}
                      style={{ height: Math.max(2, (value / maxYearMonth) * 32) }}
                    />
                  ))}
                </div>
              )}
            </Card>
          </Link>

          {stats.categoryBreakdown.some(({ amount }) => amount > 0) ? (
            <PancakeStackCard
              key={month}
              layers={stats.categoryBreakdown}
              peaks={{ all: stats.biggestExpense, ...stats.biggestByRoute }}
              currency={baseCurrency}
              month={month}
              period={monthComparisonPeriod(month).label}
              personalRouteId={personalRouteId}
            />
          ) : (
            <Card className="mt-6">
              <div className="flex flex-col items-center justify-center gap-3 py-7 text-center">
                <div aria-hidden="true" className="flex flex-col items-center gap-0.5">
                  <span className="h-2 w-10 rounded-[50%] border border-neon-cyan/30" />
                  <span className="h-2 w-12 rounded-[50%] border border-neon-violet/30" />
                  <span className="h-2 w-14 rounded-[50%] border border-neon-amber/30" />
                </div>
                <p className="font-mono text-sm text-text-secondary">
                  {stats.totalExpenses === 0
                    ? 'Your plate is empty!'
                    : 'No amounts to stack this month.'}
                </p>
              </div>
            </Card>
          )}

          {/* Monthly Burn Rate */}
          {stats.burnRate.total > 0 && (
            <BurnRateCard burnRate={stats.burnRate} currency={baseCurrency} />
          )}

          {/* Daily Spending */}
          {hasSpending && (
            <Card className="mt-6">
              <h2 className="mb-3 font-mono text-sm font-semibold text-text-secondary">
                Daily Spending
              </h2>
              <SparkBars
                data={stats.dayBreakdown}
                color="#00ffcc"
                currency={baseCurrency}
                highlightLast={false}
              />
            </Card>
          )}
        </>
      )}

      {/* Floating add button — mobile only */}
      <button
        onClick={() => (capture ? capture.openCaptureBar() : setShowQuickAdd(true))}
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
        categories={allCategories}
        panels={allPanels}
        personalRouteId={personalRouteId}
        onAdd={handleAdd}
      />
    </div>
  )
}
