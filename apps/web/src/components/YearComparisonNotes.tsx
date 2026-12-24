import type { ReactNode } from 'react'
import { formatMonth } from '@pancakemaker/ledger/month'
import type { LeftOutRoute, ReportRoute, YearComparison } from '../lib/year-comparison'

const ROUTE_NAMES = { personal: 'Personal', business: 'Business' } as const

function whyLeftOut({ route, year, months }: LeftOutRoute, through: string | null): string {
  const reason =
    months === 0
      ? `${year} has no expenses there`
      : `${year} has expenses in only ${months} ${months === 1 ? 'month' : 'months'}`
  return `${ROUTE_NAMES[route]} isn’t compared, because ${reason}${through ? ` up to ${through}` : ''}.`
}

/** The percentage, with the route that it is about when another one is left out. */
export function percentText({ percent, compared, leftOut }: YearComparison, year: string): string {
  const routes = leftOut.length > 0 ? `${compared.map((r) => ROUTE_NAMES[r]).join()} ` : ''
  return `${routes}${percent! > 0 ? '+' : ''}${percent}% vs ${year}`
}

interface YearComparisonNotesProps {
  comparison: YearComparison
  year: string
  /** The last day that counts, like "Feb 10", when that isn't the end of the year. */
  through: string | null
  firstMonths: Partial<Record<ReportRoute, string>>
  onShowOnly: (route: ReportRoute) => void
}

export function YearComparisonNotes({
  comparison: { compared, leftOut, unconverted },
  year,
  through,
  firstMonths,
  onShowOnly,
}: YearComparisonNotesProps): ReactNode {
  const startedLate = compared.filter((route) => {
    const [firstYear, month] = (firstMonths[route] ?? '').split('-')
    return firstYear === year && month !== '01'
  })
  const notes = [
    ...leftOut.map((route) => whyLeftOut(route, through)),
    ...startedLate.map(
      (route) =>
        `${ROUTE_NAMES[route]} was first logged in ${formatMonth(firstMonths[route]!)}, so that year is shorter.`,
    ),
    ...(unconverted.length > 0
      ? [`Not compared, because of a currency without a rate: ${unconverted.join(', ')}.`]
      : []),
  ]
  if (notes.length === 0) return null
  return (
    <div className="space-y-1 text-xs text-text-secondary">
      {notes.map((note) => (
        <p key={note}>{note}</p>
      ))}
      {leftOut.length > 0 && compared.length === 1 && (
        <button
          type="button"
          onClick={() => onShowOnly(compared[0])}
          className="min-h-11 font-mono text-neon-cyan hover:underline"
        >
          Show only {ROUTE_NAMES[compared[0]]}
        </button>
      )}
    </div>
  )
}
