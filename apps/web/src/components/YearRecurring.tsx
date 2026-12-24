import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { formatCurrency, formatSpendingChange } from '@pancakemaker/ledger/format'
import type { YearCharges, YearPriceChange } from '../db/renewals'
import { useRoutePrefix } from '../demo/demo-context'
import { useFirstItems } from '../hooks/useFirstItems'
import { formatDate } from '../lib/ai-values'
import { summarizeUnconverted } from '../lib/currency'
import { Card } from './Card'
import { UnconvertedNote } from './UnconvertedNote'

const FIRST_ITEMS = 8

interface Rates {
  currency: string
  convert: (amount: number, currency: string) => number
  canConvert: (currency: string) => boolean
}

interface RecurringRowProps {
  charge: Pick<YearCharges, 'name' | 'panelId' | 'routeType'>
  details: string
  children: ReactNode
}

function RecurringRow({ charge, details, children }: RecurringRowProps): ReactNode {
  const prefix = useRoutePrefix()
  return (
    <li tabIndex={-1} className="focus-visible:outline-neon-cyan">
      <Link
        to={`${prefix}/${charge.routeType}/panel/${charge.panelId}`}
        className="flex min-h-11 items-center justify-between gap-3 py-2 text-sm hover:text-neon-cyan"
      >
        <span className="min-w-0 [overflow-wrap:anywhere]">
          <bdi>{charge.name}</bdi>
          <span className="block text-xs text-text-secondary">{details}</span>
        </span>
        {children}
      </Link>
    </li>
  )
}

/** The recurring charges that cost more or less than before the year. */
export function PriceChanges({
  changes,
  convert,
}: Rates & { changes: YearPriceChange[] }): ReactNode {
  const effectOf = ({ perYear, currency }: YearPriceChange): number =>
    Math.abs(convert(perYear, currency))
  const sorted = [...changes].sort((a, b) => effectOf(b) - effectOf(a))
  const { shown, list, showAll } = useFirstItems(sorted, FIRST_ITEMS)
  if (changes.length === 0) return null
  return (
    <Card>
      <h2 className="font-mono text-sm font-semibold text-text-primary">Price changes</h2>
      <ul ref={list} className="mt-2 divide-y divide-border-dim">
        {shown.map((change) => (
          <RecurringRow
            key={change.seriesId}
            charge={change}
            details={`${formatCurrency(change.from, change.currency)} → ${formatCurrency(change.to, change.currency)} a ${change.recurrenceType === 'monthly' ? 'month' : 'year'} since ${formatDate(change.since)}`}
          >
            <span
              className={`shrink-0 font-mono font-semibold ${change.perYear > 0 ? 'text-neon-amber' : 'text-neon-cyan'}`}
            >
              {formatSpendingChange(change.perYear, change.currency)} a year
            </span>
          </RecurringRow>
        ))}
      </ul>
      {showAll}
    </Card>
  )
}

/** What the running series already cost in the next year. */
export function NextYear({
  year,
  charges,
  currency,
  convert,
  canConvert,
}: Rates & { year: string; charges: YearCharges[] }): ReactNode {
  const costOf = (charge: YearCharges): number => convert(charge.total, charge.currency)
  const sorted = [...charges].sort((a, b) => costOf(b) - costOf(a))
  const { shown, list, showAll } = useFirstItems(sorted, FIRST_ITEMS)
  const sum = (type?: YearCharges['recurrenceType']): string =>
    formatCurrency(
      charges
        .filter(({ recurrenceType }) => type === undefined || recurrenceType === type)
        .reduce((total, charge) => total + costOf(charge), 0),
      currency,
    )
  if (charges.length === 0) {
    return (
      <Card>
        <h2 className="font-mono text-sm font-semibold text-text-primary">{year} so far</h2>
        <p className="mt-2 text-sm text-text-secondary">
          Add an expense to a monthly or annual panel to see here what {year} already costs.
        </p>
      </Card>
    )
  }
  return (
    <Card>
      <h2 className="font-mono text-sm font-semibold text-text-primary">
        {year} starts at {sum()}
      </h2>
      <p className="mt-1 text-xs text-text-secondary">
        Monthly {sum('monthly')} · Annual {sum('annual')}
      </p>
      <p className="mt-1 text-xs text-text-secondary">
        That is what your monthly and annual panels already add up to, at today’s prices.
      </p>
      <UnconvertedNote summary={summarizeUnconverted(charges, canConvert)} />
      <ul ref={list} className="mt-2 divide-y divide-border-dim">
        {shown.map((charge) => (
          <RecurringRow
            key={charge.seriesId}
            charge={charge}
            details={
              charge.charges === 1
                ? 'once'
                : `${charge.charges} × ${formatCurrency(charge.total / charge.charges, charge.currency)}`
            }
          >
            <span className="shrink-0 font-mono text-text-primary">
              {formatCurrency(charge.total, charge.currency)}
            </span>
          </RecurringRow>
        ))}
      </ul>
      {showAll}
    </Card>
  )
}
