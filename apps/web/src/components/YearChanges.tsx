import type { ReactNode } from 'react'
import { formatCurrency, formatSpendingChange } from '@pancakemaker/ledger/format'
import { useFirstItems } from '../hooks/useFirstItems'
import type { CategoryChange, NameChange, TwoYears } from '../lib/year-comparison'
import { Card } from './Card'

const FIRST_CATEGORIES = 8
const FIRST_NAMES = 10

interface Shared {
  years: TwoYears<string>
  currency: string
}

const colorOf = (difference: number): string =>
  difference > 0 ? 'text-neon-amber' : 'text-neon-cyan'

function Difference({ amount, currency }: { amount: number; currency: string }): ReactNode {
  return (
    <span className={`shrink-0 font-mono text-sm font-semibold ${colorOf(amount)}`}>
      {formatSpendingChange(amount, currency)}
    </span>
  )
}

// More of a refund is less money, so "more often" would read the wrong way around.
function whyOf(
  { parts, names }: CategoryChange,
  years: TwoYears<string>,
): { amount: number; why: string }[] {
  const hasRefunds = names.some(({ earlier, later }) => earlier.total < 0 || later.total < 0)
  const direction = (amount: number): string => (amount > 0 ? 'more' : 'less')
  return [
    { amount: parts.onlyLater, why: `not in ${years.earlier}` },
    { amount: parts.onlyEarlier, why: `not in ${years.later}` },
    {
      amount: parts.often,
      why: hasRefunds ? 'from how often' : `${direction(parts.often)} often`,
    },
    {
      amount: parts.perTime,
      why: hasRefunds ? 'from the amount per time' : `${direction(parts.perTime)} per time`,
    },
  ].filter(({ amount }) => amount !== 0)
}

function timesText({ count, total }: NameChange['later'], currency: string): string {
  const about = total % count === 0 ? '' : 'about '
  return `${count} × ${about}${formatCurrency(total / count, currency)}`
}

function yearsText({ earlier, later }: NameChange, { years, currency }: Shared): string {
  if (earlier.count === 0) return `Not in ${years.earlier} → ${timesText(later, currency)}`
  if (later.count === 0) return `${timesText(earlier, currency)} → not in ${years.later}`
  return `${timesText(earlier, currency)} → ${timesText(later, currency)}`
}

function Names({ change, ...shared }: Shared & { change: CategoryChange }): ReactNode {
  const { shown, list, showAll } = useFirstItems(change.names, FIRST_NAMES)
  return (
    <>
      <ul ref={list} aria-label={`${change.name} by name`} className="space-y-2">
        {shown.map((name, index) => (
          <li
            key={index}
            tabIndex={-1}
            className="flex items-baseline justify-between gap-3 text-sm focus-visible:outline-neon-cyan"
          >
            <span className="min-w-0 [overflow-wrap:anywhere]">
              {name.name ? <bdi>{name.name}</bdi> : <i>No description</i>}
              <span className="block text-xs text-text-secondary">{yearsText(name, shared)}</span>
            </span>
            <Difference amount={name.difference} currency={shared.currency} />
          </li>
        ))}
      </ul>
      {showAll}
    </>
  )
}

function Category({
  change,
  isOpen,
  ...shared
}: Shared & { change: CategoryChange; isOpen: boolean }): ReactNode {
  const { years, currency } = shared
  return (
    <details className="group" open={isOpen || undefined}>
      <summary className="flex min-h-14 cursor-pointer list-none items-center gap-2 rounded-md px-2 py-2 hover:bg-bg-elevated/50 focus-visible:outline-neon-cyan [&::-webkit-details-marker]:hidden">
        <span
          aria-hidden="true"
          className="size-2 shrink-0 rounded-full"
          style={{ backgroundColor: change.color }}
        />
        <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
          <span className="text-sm font-semibold text-text-primary">{change.name}</span>{' '}
          <span className="text-xs text-text-secondary">
            {change.route === 'personal' ? 'Personal' : 'Business'}
          </span>
          <span className="block text-xs text-text-secondary">
            {formatCurrency(change.earlier, currency)} → {formatCurrency(change.later, currency)}
          </span>
        </span>
        <Difference amount={change.difference} currency={currency} />
        <span
          aria-hidden="true"
          className="text-text-secondary transition-transform group-open:rotate-90"
        >
          ›
        </span>
      </summary>
      <div className="space-y-3 px-2 pb-4 pl-6">
        <ul
          aria-label={`Why ${change.name} changed`}
          className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-text-secondary"
        >
          {whyOf(change, years).map(({ amount, why }) => (
            <li key={why}>
              <span className={`font-mono font-semibold ${colorOf(amount)}`}>
                {formatSpendingChange(amount, currency)}
              </span>{' '}
              {why}
            </li>
          ))}
        </ul>
        <Names change={change} {...shared} />
      </div>
    </details>
  )
}

/** What changed between two years, by category and by name. */
export function YearChanges({
  changes,
  ...shared
}: Shared & { changes: CategoryChange[] }): ReactNode {
  const { shown, list, showAll } = useFirstItems(changes, FIRST_CATEGORIES)
  return (
    <Card>
      <h2 className="font-mono text-sm font-semibold text-text-primary">What changed</h2>
      {changes.length === 0 ? (
        <p className="mt-2 text-sm text-text-secondary">
          Every category is the same as in {shared.years.earlier}.
        </p>
      ) : (
        <>
          <p className="mt-1 text-xs text-text-secondary">
            It goes by the names of your expenses, so a renamed one shows as two.
          </p>
          <ul ref={list} className="mt-2 divide-y divide-border-dim">
            {shown.map((change, index) => (
              <li key={change.id} tabIndex={-1} className="focus-visible:outline-neon-cyan">
                <Category change={change} isOpen={index === 0} {...shared} />
              </li>
            ))}
          </ul>
          {showAll}
        </>
      )}
    </Card>
  )
}
