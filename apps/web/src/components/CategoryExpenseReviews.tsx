import {
  buyAgainChoices,
  buyAgainLabels,
  type BuyAgain,
  type summarizeExpenseReviews,
} from '@pancakemaker/ledger/expense-review'
import { formatCurrency } from '@pancakemaker/ledger/format'
import type { UnconvertedSummary } from '../lib/currency'
import { buyAgainTone } from './ExpenseReviewControls'
import { UnconvertedNote } from './UnconvertedNote'

const colors: Record<BuyAgain, string> = {
  yes: 'bg-neon-cyan',
  maybe: 'bg-neon-amber',
  no: 'bg-neon-magenta',
}

export function CategoryExpenseReviews({
  summary,
  currency,
  unconverted,
  selected,
  onSelect,
}: {
  summary: ReturnType<typeof summarizeExpenseReviews>
  currency: string
  unconverted: UnconvertedSummary
  selected: BuyAgain | null
  onSelect: (choice: BuyAgain | null) => void
}) {
  if (summary.count === 0) return null

  return (
    <section
      aria-label="Purchase satisfaction"
      className="mt-4 space-y-3 rounded-lg border border-border-dim bg-bg-card px-3 py-3 sm:px-4"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h2 className="font-mono text-sm font-semibold text-text-primary">
          Would you buy it again?
        </h2>
        <p className="text-xs text-text-secondary">
          <span className="font-mono text-text-primary">
            {formatCurrency(summary.reviewed, currency)}
          </span>
          {' of '}
          <span className="font-mono">{formatCurrency(summary.total, currency)}</span>
          {' reviewed'}
        </p>
      </div>
      {summary.total > 0 && (
        <div aria-hidden="true" className="flex h-1.5 overflow-hidden rounded-full bg-bg-elevated">
          {buyAgainChoices.map((choice) => (
            <span
              key={choice}
              className={colors[choice]}
              style={{ width: `${(summary.groups[choice].amount / summary.total) * 100}%` }}
            />
          ))}
        </div>
      )}
      <div className="grid grid-cols-3 gap-2">
        {buyAgainChoices.map((choice) => {
          const group = summary.groups[choice]
          const pressed = selected === choice
          return (
            <button
              key={choice}
              type="button"
              aria-pressed={pressed}
              disabled={group.count === 0}
              onClick={() => onSelect(pressed ? null : choice)}
              className={`flex min-w-0 flex-col items-start gap-1 rounded-md border px-2 py-2 text-left font-mono text-xs transition-colors enabled:hover:bg-bg-elevated focus-visible:outline-neon-cyan sm:px-3 ${
                pressed
                  ? `border-current bg-bg-elevated ${buyAgainTone[choice]}`
                  : 'border-border-dim bg-bg-secondary'
              }`}
            >
              <span className={group.count > 0 ? buyAgainTone[choice] : 'text-text-secondary'}>
                {buyAgainLabels[choice]}
              </span>
              <span className="max-w-full break-words text-text-primary">
                {formatCurrency(group.amount, currency)}
              </span>
            </button>
          )
        })}
      </div>
      {unconverted.count > 0 && <UnconvertedNote summary={unconverted} />}
      {selected && (
        <button
          type="button"
          onClick={() => onSelect(null)}
          className="min-h-8 text-xs text-neon-cyan transition-colors hover:underline"
        >
          Show all expenses
        </button>
      )}
    </section>
  )
}
