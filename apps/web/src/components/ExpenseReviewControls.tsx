import { useId, useRef, useState } from 'react'
import {
  buyAgainChoices,
  buyAgainLabels,
  formatCostPerUse,
  parseUseCount,
  type BuyAgain,
  type ExpenseReview,
} from '@pancakemaker/ledger/expense-review'
import { Button } from './Button'
import { FormInput } from './FormInput'

export const buyAgainTone: Record<BuyAgain, string> = {
  yes: 'text-neon-cyan',
  maybe: 'text-neon-amber',
  no: 'text-neon-magenta',
}

export function BuyAgainPicker({
  value,
  onChange,
}: {
  value: BuyAgain | null
  onChange: (value: BuyAgain | null) => void
}) {
  const labelId = useId()
  return (
    <div className="space-y-1.5" role="group" aria-labelledby={labelId}>
      <p id={labelId} className="text-xs font-medium text-text-secondary">
        Would you buy it again?
      </p>
      <div className="grid grid-cols-3 gap-2">
        {buyAgainChoices.map((choice) => (
          <button
            key={choice}
            type="button"
            aria-pressed={choice === value}
            onClick={() => onChange(choice === value ? null : choice)}
            className={`min-h-10 rounded-md border px-2 py-1.5 font-mono text-xs transition-colors hover:border-border-glow hover:bg-bg-elevated focus-visible:outline-neon-cyan disabled:opacity-50 ${
              choice === value
                ? `border-current bg-bg-elevated ${buyAgainTone[choice]}`
                : 'border-border-dim bg-bg-primary text-text-secondary'
            }`}
          >
            {buyAgainLabels[choice]}
          </button>
        ))}
      </div>
    </div>
  )
}

type UseField = 'planned_uses' | 'actual_uses'

export function ExpenseReviewControls({
  review,
  amount,
  currency,
  period,
  onChange,
}: {
  review: ExpenseReview
  amount: number
  currency: string
  period?: string
  onChange: (change: Partial<ExpenseReview> | 'increment') => Promise<boolean>
}) {
  const inputId = useId()
  const [editing, setEditing] = useState<UseField | null>(null)
  const [draft, setDraft] = useState('')
  const trigger = useRef<HTMLButtonElement | null>(null)
  const parsed = parseUseCount(draft, editing === 'planned_uses' ? 1 : 0)
  const invalid = draft !== '' && parsed === null
  const periodText = period ? ` for this charge (${period})` : ''

  function closeInput() {
    setEditing(null)
    requestAnimationFrame(() => trigger.current?.focus())
  }

  async function saveCount() {
    if (!editing || invalid) return
    if (parsed === review[editing] || (await onChange({ [editing]: parsed }))) closeInput()
  }

  return (
    <div className="space-y-3 rounded-md border border-border-dim bg-bg-card/60 p-3">
      <BuyAgainPicker
        value={review.buy_again}
        onChange={(choice) => void onChange({ buy_again: choice })}
      />
      <div className="space-y-1.5 border-t border-border-dim pt-2.5">
        <p className="text-xs font-medium text-text-secondary">Cost per use</p>
        {(['planned_uses', 'actual_uses'] as const).map((field) => {
          const planned = field === 'planned_uses'
          const count = review[field]
          return (
            <div key={field} className="flex min-h-11 items-center justify-between gap-2">
              <div className="min-w-0 space-y-0.5 text-xs">
                <span className={count === null ? 'text-text-secondary' : 'text-text-primary'}>
                  {planned ? 'Planned' : 'Used so far'}
                </span>
                {count !== null && (
                  <span className="block font-mono text-neon-cyan">
                    {count > 0
                      ? `${planned ? '' : 'About '}${formatCostPerUse(amount, currency, count)}`
                      : '0 uses yet'}
                  </span>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <Button
                  type="button"
                  variant="ghost"
                  className="min-h-11 px-2 font-mono text-xs"
                  aria-expanded={editing === field}
                  aria-controls={editing === field ? inputId : undefined}
                  aria-label={
                    count === null ? undefined : `Edit ${planned ? 'planned' : 'actual'} uses`
                  }
                  onClick={(event) => {
                    trigger.current = event.currentTarget
                    setDraft(count === null ? '' : String(count))
                    setEditing(field)
                  }}
                >
                  {count === null
                    ? planned
                      ? 'Plan uses'
                      : 'Add uses'
                    : `${count} ${count === 1 ? 'use' : 'uses'}`}
                </Button>
                {!planned && count !== null && (
                  <Button
                    type="button"
                    variant="secondary"
                    className="min-h-11 px-2 font-mono text-xs"
                    aria-label="Log one use"
                    onClick={() => void onChange('increment')}
                  >
                    +1
                  </Button>
                )}
              </div>
            </div>
          )
        })}
        {editing && (
          <div className="space-y-2 rounded-md border border-border-dim bg-bg-secondary p-2.5">
            <FormInput
              id={inputId}
              label={
                editing === 'planned_uses'
                  ? `How many times do you expect to use it${periodText}?`
                  : `About how many times have you used it${periodText}?`
              }
              autoFocus
              inputMode="numeric"
              value={draft}
              aria-invalid={invalid}
              mono
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === 'Escape') {
                  event.preventDefault()
                  if (event.key === 'Enter') void saveCount()
                  else closeInput()
                }
              }}
            />
            {invalid && (
              <p className="text-xs text-neon-amber">
                Enter a whole number
                {editing === 'planned_uses' ? ' above zero' : ' of zero or more'}.
              </p>
            )}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" onClick={closeInput}>
                Cancel
              </Button>
              <Button
                type="button"
                variant="secondary"
                disabled={invalid}
                onClick={() => void saveCount()}
              >
                {draft === '' && review[editing] !== null ? 'Clear count' : 'Save count'}
              </Button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
