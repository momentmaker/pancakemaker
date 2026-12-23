import { useState, type CSSProperties } from 'react'
import { Link } from 'react-router-dom'
import type { DashboardExpenseRow } from '@pancakemaker/ledger/queries'
import { useRoutePrefix } from '../demo/demo-context'
import type { CategorySpend } from '../hooks/useDashboardStats'
import { formatCurrency, formatSpendingChange } from '@pancakemaker/ledger/format'
import { REPORT_SCOPES, type ReportScope } from '../lib/reports'
import { AmountDisplay } from './AmountDisplay'
import { EmptyState } from './EmptyState'
import './pancake-stack.css'

interface PancakeStackProps {
  layers: CategorySpend[]
  peaks: Record<ReportScope, DashboardExpenseRow | null>
  currency: string
  month: string
  period: string
  personalRouteId: string
}

interface StackLayer {
  id: string
  name: string
  route?: CategorySpend['route']
  color: string
  amount: number
  previousAmount: number | null
  categories: CategorySpend[]
}

const MAX_LAYERS = 5

function stackLayers(categories: CategorySpend[]): StackLayer[] {
  const primary = categories.length <= MAX_LAYERS ? categories : categories.slice(0, MAX_LAYERS - 1)
  const layers: StackLayer[] = primary.map((category) => ({ ...category, categories: [category] }))
  const other = categories.slice(primary.length)
  if (other.length > 0) {
    layers.push({
      id: 'other',
      name: 'Other categories',
      color: '#9caccf',
      amount: other.reduce((sum, category) => sum + category.amount, 0),
      previousAmount: other.some((category) => category.previousAmount === null)
        ? null
        : other.reduce((sum, category) => sum + (category.previousAmount ?? 0), 0),
      categories: other,
    })
  }
  return layers.sort((a, b) => b.amount - a.amount)
}

function layerName(layer: StackLayer) {
  return layer.route
    ? `${layer.name} · ${layer.route === 'personal' ? 'Personal' : 'Business'}`
    : layer.name
}

export default function PancakeStack({
  layers: categories,
  peaks,
  currency,
  month,
  period,
  personalRouteId,
}: PancakeStackProps) {
  const prefix = useRoutePrefix()
  const [scope, setScope] = useState<ReportScope>('all')
  const [selection, setSelection] = useState<string | null>(null)

  const layers = stackLayers(
    categories.filter(
      (category) => category.amount > 0 && (scope === 'all' || category.route === scope),
    ),
  )
  const selected = layers.find(({ id }) => id === selection) ?? layers[0]
  const total = layers.reduce((sum, layer) => sum + layer.amount, 0)
  const biggest = peaks[scope]
  const route = biggest?.route_id === personalRouteId ? 'personal' : 'business'
  const difference =
    !selected || selected.previousAmount === null ? null : selected.amount - selected.previousAmount

  const categoryPath = (category: CategorySpend) =>
    `${prefix}/${category.route}/category/${category.id}?month=${month}`

  return (
    <>
      <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
        <div role="group" aria-label="Stack spending scope" className="flex flex-wrap gap-1">
          {REPORT_SCOPES.map((choice) => (
            <button
              key={choice}
              type="button"
              aria-pressed={choice === scope}
              className="min-h-10 rounded-md border border-transparent px-3 font-mono text-xs capitalize text-text-secondary hover:text-text-primary aria-pressed:border-border-glow aria-pressed:bg-neon-cyan/10 aria-pressed:text-neon-cyan"
              onClick={() => setScope(choice)}
            >
              {choice}
            </button>
          ))}
        </div>
        {selected && (
          <div className="flex flex-wrap items-baseline gap-x-2">
            <span className="text-xs text-text-secondary">In this stack</span>
            <AmountDisplay amount={total} currency={currency} size="sm" />
          </div>
        )}
      </div>

      {!selected ? (
        <div className="mt-3">
          <EmptyState
            message={`No ${scope === 'all' ? '' : scope + ' '}spending to stack this month.`}
          />
        </div>
      ) : (
        <div className="mt-3 grid min-w-0 gap-4 md:grid-cols-[1.1fr_minmax(0,1fr)] md:items-start">
          <div className="min-w-0 rounded-xl border border-border-dim bg-bg-primary/40">
            <div
              className="pancake-stage"
              role="group"
              aria-label="Pancake layers"
              style={{ '--layer-count': layers.length } as CSSProperties}
            >
              <div className="pancake-plate" aria-hidden="true" />
              {layers.map((layer, index) => (
                <button
                  key={layer.id}
                  type="button"
                  tabIndex={-1}
                  aria-label={`${layerName(layer)}, ${formatCurrency(layer.amount, currency)}`}
                  aria-pressed={selected.id === layer.id}
                  className="pancake-layer"
                  style={
                    {
                      '--layer-color': layer.color,
                      '--layer-index': index,
                      '--layer-width': `${47 + (layer.amount / layers[0].amount) * 34}%`,
                    } as CSSProperties
                  }
                  onClick={() => setSelection(layer.id)}
                >
                  <span className="pancake-slice" aria-hidden="true" />
                </button>
              ))}
              {biggest && <div className="pancake-butter" aria-hidden="true" />}
            </div>
            <div
              className="flex min-w-0 items-center justify-center gap-2 px-3 pb-3 text-center font-mono text-xs text-text-secondary"
              aria-hidden="true"
            >
              <span
                className="size-2 shrink-0 rounded-full"
                style={{ backgroundColor: selected.color }}
              />
              <span className="break-words">{layerName(selected)}</span>
            </div>
          </div>

          <div className="min-w-0 space-y-3">
            <div
              className="rounded-lg border border-border-dim bg-bg-elevated/35 p-3"
              style={{ borderInlineStartColor: selected.color }}
            >
              <div role="status" aria-live="polite" aria-atomic="true">
                <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                  <h3 className="min-w-0 break-words text-sm font-semibold text-text-primary">
                    {layerName(selected)}
                  </h3>
                  <AmountDisplay amount={selected.amount} currency={currency} />
                </div>
                <p className="mt-1 text-xs text-text-secondary">
                  {Math.round((selected.amount / total) * 100)}% of this stack
                  {difference !== null && (
                    <>
                      {' '}
                      ·{' '}
                      <span
                        className={
                          difference > 0
                            ? 'text-neon-amber'
                            : difference < 0
                              ? 'text-neon-cyan'
                              : undefined
                        }
                      >
                        {formatSpendingChange(difference, currency)}
                      </span>{' '}
                      {period}
                    </>
                  )}
                </p>
              </div>
              {selected.categories.length === 1 ? (
                <Link
                  data-fhint
                  to={categoryPath(selected.categories[0])}
                  className="mt-1 inline-flex min-h-10 items-center rounded font-mono text-xs font-medium text-neon-cyan hover:underline"
                >
                  View expenses{' '}
                  <span aria-hidden="true" className="ml-1">
                    →
                  </span>
                </Link>
              ) : (
                <details className="group mt-1">
                  <summary className="flex min-h-10 cursor-pointer list-none items-center gap-1 font-mono text-xs text-neon-cyan [&::-webkit-details-marker]:hidden">
                    View grouped categories{' '}
                    <span aria-hidden="true" className="inline-block group-open:rotate-90">
                      ›
                    </span>
                  </summary>
                  <ul className="divide-y divide-border-dim">
                    {selected.categories.map((category) => (
                      <li key={category.id}>
                        <Link
                          to={categoryPath(category)}
                          className="flex min-h-10 items-center justify-between gap-2 py-1 text-sm hover:text-neon-cyan"
                        >
                          <span className="min-w-0 break-words">
                            {category.name}{' '}
                            <span className="text-xs capitalize text-text-secondary">
                              {category.route}
                            </span>
                          </span>
                          <AmountDisplay amount={category.amount} currency={currency} size="sm" />
                        </Link>
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </div>
            <ul
              className="divide-y divide-border-dim overflow-hidden rounded-lg border border-border-dim"
              aria-label="Category spending"
            >
              {layers.map((layer) => (
                <li key={layer.id}>
                  <button
                    type="button"
                    aria-label={`Select ${layerName(layer)}`}
                    aria-pressed={selected.id === layer.id}
                    className="flex min-h-11 w-full items-center justify-between gap-2 px-3 py-1.5 text-left text-sm hover:bg-bg-elevated/60 aria-pressed:bg-bg-elevated focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-neon-cyan"
                    onClick={() => setSelection(layer.id)}
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <span
                        className="size-2 shrink-0 rounded-full"
                        style={{ backgroundColor: layer.color }}
                      />
                      <span className="min-w-0 break-words">
                        <span className="block font-medium">{layer.name}</span>
                        {layer.route && (
                          <span className="block text-xs capitalize text-text-secondary">
                            {layer.route}
                          </span>
                        )}
                      </span>
                    </span>
                    <AmountDisplay amount={layer.amount} currency={currency} size="sm" />
                  </button>
                </li>
              ))}
            </ul>
            {biggest && (
              <Link
                data-fhint
                to={`${prefix}/${route}/panel/${biggest.panel_id}?month=${biggest.date.slice(0, 7)}#expense-${biggest.id}`}
                className="flex min-h-12 flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-lg border border-neon-amber/30 bg-neon-amber/5 px-3 py-2 hover:border-neon-amber/60"
              >
                <span className="min-w-0 break-words text-sm">
                  <span className="block font-mono text-xs font-semibold text-neon-amber">
                    Biggest Pancake
                  </span>
                  {biggest.description || biggest.category_name}
                </span>
                <span className="flex items-baseline gap-2 text-neon-amber">
                  <AmountDisplay amount={biggest.amount} currency={biggest.currency} size="sm" />
                  <span aria-hidden="true">→</span>
                </span>
              </Link>
            )}
          </div>
        </div>
      )}
    </>
  )
}
