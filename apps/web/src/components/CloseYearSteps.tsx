import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { NO_RECEIPT_TAG, NOT_DUPLICATE_TAG } from '@pancakemaker/ledger/answer-tags'
import { formatCurrency } from '@pancakemaker/ledger/format'
import type { TaxExpense } from '@pancakemaker/ledger/tax-expenses'
import { useExpenseEditor } from '../hooks/useExpenseEditor'
import { useFirstItems } from '../hooks/useFirstItems'
import { useFocusAfterSettling } from '../hooks/useFocusAfterSettling'
import { useSettleExpense } from '../hooks/useSettleExpense'
import { formatDate } from '../lib/ai-values'
import type { PossibleDuplicate } from '../lib/year-check'
import { Button } from './Button'

const FIRST_ITEMS = 10

const titleOf = ({ description, receipts, category }: TaxExpense): string =>
  description.trim() || receipts.find(({ vendor }) => vendor)?.vendor || category

const amountOf = ({ amount, currency }: TaxExpense): string => formatCurrency(amount, currency)

interface StepProps {
  title: string
  left: number
  children: ReactNode
}

export function Step({ title, left, children }: StepProps): ReactNode {
  return (
    <details
      open={left > 0 || undefined}
      className="rounded-lg border border-border-dim bg-bg-card p-4"
    >
      <summary className="flex min-h-8 cursor-pointer items-center justify-between gap-3 focus-visible:outline-neon-cyan">
        <h2 className="font-mono text-sm font-semibold text-text-primary">{title}</h2>
        <span className={`font-mono text-sm ${left > 0 ? 'text-neon-amber' : 'text-neon-lime'}`}>
          {left > 0 ? `${left} left` : 'Done'}
        </span>
      </summary>
      <div className="mt-3 text-sm text-text-secondary">{children}</div>
    </details>
  )
}

function ExpenseButton({ expense, note }: { expense: TaxExpense; note?: string }): ReactNode {
  const openEditor = useExpenseEditor()
  return (
    <button
      type="button"
      onClick={() => openEditor?.(expense.id)}
      className="flex min-h-11 min-w-0 flex-1 items-center justify-between gap-3 rounded-md px-2 py-1 text-left hover:bg-bg-elevated/60 focus-visible:outline-neon-cyan"
    >
      <span className="min-w-0 [overflow-wrap:anywhere]">
        <bdi className="text-text-primary">{titleOf(expense)}</bdi>
        <span className="block text-xs">
          {[formatDate(expense.date), expense.category, note].filter(Boolean).join(' · ')}
        </span>
      </span>
      <span className="shrink-0 font-mono text-text-primary">{amountOf(expense)}</span>
    </button>
  )
}

const DOUBLE_TAP_MS = 500

/**
 * Runs one action at a time. The next one has to wait until the list shows what this one did, and a
 * second tap must not hit what moved into its place.
 */
function useAction(items: readonly unknown[]): {
  problem: ReactNode
  run: (action: () => Promise<boolean>) => void
} {
  const [hasFailed, setHasFailed] = useState(false)
  const isBusy = useRef(false)
  const lastPress = useRef(-Infinity)

  useEffect(() => {
    isBusy.current = false
  }, [items])

  async function attempt(action: () => Promise<boolean>): Promise<void> {
    try {
      const changesList = await action()
      if (!changesList) isBusy.current = false
    } catch (error) {
      console.error('Couldn’t settle an expense', error)
      isBusy.current = false
      setHasFailed(true)
    }
  }

  return {
    problem: hasFailed && (
      <p role="alert" className="mt-2 text-red-400">
        Couldn’t save that. Try again.
      </p>
    ),
    run: (action) => {
      const now = performance.now()
      if (isBusy.current || now - lastPress.current < DOUBLE_TAP_MS) return
      lastPress.current = now
      isBusy.current = true
      setHasFailed(false)
      void attempt(action)
    },
  }
}

export function TrayStep({ count }: { count: number }): ReactNode {
  return (
    <Step title="Receipts to review" left={count}>
      {count === 0 ? (
        <p>Every receipt is on an expense.</p>
      ) : (
        <Link to="/receipts" className="text-neon-cyan hover:underline">
          {count === 1
            ? '1 receipt isn’t on an expense yet'
            : `${count} receipts aren’t on an expense yet`}
        </Link>
      )}
    </Step>
  )
}

export function MissingReceiptsStep({ expenses }: { expenses: TaxExpense[] }): ReactNode {
  const { answer } = useSettleExpense()
  const { problem, run } = useAction(expenses)
  const { shown, list, showAll } = useFirstItems(expenses, FIRST_ITEMS)
  const focusAfter = useFocusAfterSettling(list, expenses)

  const settle = (expense: TaxExpense, index: number): void =>
    run(async () => {
      focusAfter(index)
      await answer(expense.id, NO_RECEIPT_TAG, `No receipt exists for ${titleOf(expense)}`)
      return true
    })

  return (
    <Step title="Missing receipts" left={expenses.length}>
      {expenses.length === 0 ? (
        <p>Every expense has a receipt, or you said that there is none.</p>
      ) : (
        <p>Open one to add its receipt. If there never was one, say so, and it’s settled.</p>
      )}
      {problem}
      <ul ref={list} className="mt-2 divide-y divide-border-dim">
        {shown.map((expense, index) => (
          <li
            key={expense.id}
            tabIndex={-1}
            className="flex flex-wrap items-center justify-end gap-x-2 py-1 focus-visible:outline-neon-cyan sm:flex-nowrap"
          >
            <ExpenseButton expense={expense} />
            <Button
              variant="ghost"
              className="min-h-11 shrink-0 px-2 text-xs sm:px-4 sm:text-sm"
              aria-label={`There is no receipt for ${titleOf(expense)}`}
              onClick={() => settle(expense, index)}
            >
              There is none
            </Button>
          </li>
        ))}
      </ul>
      {showAll}
    </Step>
  )
}

export function DuplicatesStep({ duplicates }: { duplicates: PossibleDuplicate[] }): ReactNode {
  const { answer, remove } = useSettleExpense()
  const { problem, run } = useAction(duplicates)
  const { shown, list, showAll } = useFirstItems(duplicates, FIRST_ITEMS)
  const focusAfter = useFocusAfterSettling(list, duplicates)

  const keepBoth = ({ later }: PossibleDuplicate, index: number): void =>
    run(async () => {
      focusAfter(index)
      await answer(later.id, NOT_DUPLICATE_TAG, `Kept both of ${amountOf(later)}`)
      return true
    })

  const removeOne = (expense: TaxExpense, index: number): void =>
    run(async () => {
      const isRemoved = await remove(expense.id)
      if (isRemoved) focusAfter(index)
      return isRemoved
    })

  return (
    <Step title="Possible duplicates" left={duplicates.length}>
      <p>
        {duplicates.length === 0
          ? 'No two expenses look like the same one.'
          : 'The same amount within 5 days, and not a receipt for each.'}
      </p>
      {problem}
      <ul ref={list} className="mt-2 divide-y divide-border-dim">
        {shown.map((pair, index) => (
          <li
            key={`${pair.earlier.id}/${pair.later.id}`}
            tabIndex={-1}
            className="py-2 focus-visible:outline-neon-cyan"
          >
            {[pair.earlier, pair.later].map((expense) => (
              <div key={expense.id} className="flex items-center gap-2">
                <ExpenseButton
                  expense={expense}
                  note={expense.receipts.length > 0 ? 'Has a receipt' : 'No receipt'}
                />
                <Button
                  variant="ghost"
                  className="min-h-11 shrink-0 px-2 text-xs sm:px-4 sm:text-sm"
                  aria-label={`Delete ${titleOf(expense)}, ${formatDate(expense.date)}`}
                  onClick={() => removeOne(expense, index)}
                >
                  Delete
                </Button>
              </div>
            ))}
            <Button
              variant="secondary"
              className="mt-1"
              aria-label={`Keep both of ${amountOf(pair.later)}, ${formatDate(pair.later.date)}`}
              onClick={() => keepBoth(pair, index)}
            >
              Keep both
            </Button>
          </li>
        ))}
      </ul>
      {showAll}
    </Step>
  )
}

interface ExpenseListStepProps {
  title: string
  expenses: TaxExpense[]
  whatToDo: string
  whenDone: string
}

export function ExpenseListStep({
  title,
  expenses,
  whatToDo,
  whenDone,
}: ExpenseListStepProps): ReactNode {
  const { shown, list, showAll } = useFirstItems(expenses, FIRST_ITEMS)
  return (
    <Step title={title} left={expenses.length}>
      <p>{expenses.length === 0 ? whenDone : whatToDo}</p>
      <ul ref={list} className="mt-2 divide-y divide-border-dim">
        {shown.map((expense) => (
          <li key={expense.id} tabIndex={-1} className="flex focus-visible:outline-neon-cyan">
            <ExpenseButton expense={expense} />
          </li>
        ))}
      </ul>
      {showAll}
    </Step>
  )
}
