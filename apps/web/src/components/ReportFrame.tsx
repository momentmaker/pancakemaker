import { useEffect, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { useRoutePrefix } from '../demo/demo-context'
import { REPORT_SCOPES, reportPath, type ReportPeriod, type ReportScope } from '../lib/reports'
import { AmountDisplay } from './AmountDisplay'
import { Card } from './Card'

const choices: { period: ReportPeriod; label: string }[] = [
  { period: 'month', label: 'Month' },
  { period: 'year', label: 'Year' },
]

export function ReportFrame({
  title,
  period,
  month,
  scope,
  picker,
  children,
}: {
  title: string
  period: ReportPeriod
  month: string
  scope: ReportScope
  picker: ReactNode
  children: ReactNode
}) {
  const prefix = useRoutePrefix()
  const [params, setParams] = useSearchParams()
  useEffect(() => {
    if (window.scrollY > 0) window.scrollTo(0, 0)
  }, [period])
  return (
    <div className="mx-auto max-w-4xl space-y-4">
      <header className="space-y-3">
        <Link
          to={`${prefix}/?month=${month}`}
          className="inline-flex min-h-8 items-center text-sm text-text-secondary hover:text-neon-cyan"
        >
          ← Dashboard
        </Link>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <h1 className="font-mono text-2xl font-bold text-neon-cyan">{title}</h1>
          <nav
            aria-label="Review period"
            className="grid grid-cols-2 gap-1 rounded-lg border border-border-dim bg-bg-card p-1 sm:min-w-48"
          >
            {choices.map((option) => (
              <Link
                key={option.period}
                to={reportPath(prefix, option.period, month, scope)}
                aria-current={period === option.period ? 'page' : undefined}
                className="rounded-md px-4 py-2 text-center font-mono text-sm font-medium text-text-secondary hover:text-text-primary aria-[current=page]:bg-neon-cyan/15 aria-[current=page]:text-neon-cyan"
              >
                {option.label}
              </Link>
            ))}
          </nav>
        </div>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0 sm:w-72">{picker}</div>
          <div
            role="group"
            aria-label="Spending scope"
            className="flex flex-wrap items-center gap-1"
          >
            {REPORT_SCOPES.map((choice) => (
              <button
                key={choice}
                type="button"
                aria-pressed={choice === scope}
                className="min-h-9 rounded-md border border-transparent px-3 font-mono text-xs capitalize text-text-secondary hover:text-text-primary aria-pressed:border-border-dim aria-pressed:bg-bg-card aria-pressed:text-text-primary"
                onClick={() => {
                  const next = new URLSearchParams(params)
                  if (choice === 'all') next.delete('scope')
                  else next.set('scope', choice)
                  setParams(next, { replace: true, preventScrollReset: true })
                }}
              >
                {choice}
              </button>
            ))}
          </div>
        </div>
      </header>
      {children}
    </div>
  )
}

export function ReportSummary({
  label,
  amount,
  currency,
  context,
  change,
  footer,
}: {
  label: string
  amount: number
  currency: string
  context?: string
  change?: { text: string; direction: number }
  footer?: ReactNode
}) {
  return (
    <Card glow className="min-w-0">
      <p className="font-mono text-xs font-semibold text-text-secondary">{label}</p>
      <div className="mt-1">
        <AmountDisplay amount={amount} currency={currency} size="lg" />
      </div>
      {(context || change) && (
        <div className="mt-2 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
          {context && <p className="text-sm text-text-secondary">{context}</p>}
          {change && (
            <p
              className={`font-mono text-sm font-semibold ${change.direction > 0 ? 'text-neon-amber' : change.direction < 0 ? 'text-neon-cyan' : 'text-text-secondary'}`}
            >
              {change.text}
            </p>
          )}
        </div>
      )}
      {footer && <div className="mt-3 border-t border-border-dim pt-2">{footer}</div>}
    </Card>
  )
}
