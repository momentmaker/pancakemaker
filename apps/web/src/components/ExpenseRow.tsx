import { useState, useRef, useEffect, useCallback, forwardRef, useImperativeHandle } from 'react'
import { Link } from 'react-router-dom'
import { type ExpenseRow as ExpenseRowType, type CategoryRow } from '@pancakemaker/ledger/queries'
import { AMOUNT_HELP, parseAmount } from '@pancakemaker/ledger/amount'
import { MAX_TEXT_LENGTH } from '../lib/text-limit'
import { AmountDisplay } from './AmountDisplay'
import { Badge } from './Badge'
import { useExpenseEditor } from '../hooks/useExpenseEditor'
import { formatCostPerUse, type ExpenseReview } from '@pancakemaker/ledger/expense-review'
import { buyAgainTone } from './ExpenseReviewControls'

interface ExpenseRowProps {
  expense: ExpenseRowType & Partial<ExpenseReview>
  category?: CategoryRow
  onUpdateAmount: (id: string, amount: number) => Promise<void>
  onUpdateDescription?: (id: string, description: string) => Promise<void>
  onDuplicate?: (expense: ExpenseRowType) => Promise<void>
  onDelete: (id: string) => Promise<void>
  onStopRecurring?: (expense: ExpenseRowType) => Promise<void>
  // Deleting this one also stops the charges after it.
  startsSeries?: boolean
  tags?: string[]
  tagLinkPrefix?: string
  onRemoveTag?: (expenseId: string, tag: string) => Promise<void>
  cursored?: boolean
}

// Imperative surface the keyboard cursor drives. Lets the global shortcut layer
// trigger this row's existing edit / 2-tap-delete / duplicate UX without
// duplicating any of it.
export interface ExpenseRowHandle {
  startEdit: () => void
  startConfirmDelete: () => void
  confirmDelete: () => void
  cancelConfirm: () => void
  isConfirming: () => boolean
  duplicate: () => void
}

function centsToDollars(cents: number): string {
  return (cents / 100).toFixed(2)
}

const reviewLabel = {
  yes: 'Would buy again',
  maybe: 'Might buy again',
  no: 'Would skip next time',
} as const

export const ExpenseRow = forwardRef<ExpenseRowHandle, ExpenseRowProps>(function ExpenseRow(
  {
    expense,
    category,
    onUpdateAmount,
    onUpdateDescription,
    onDuplicate,
    onDelete,
    onStopRecurring,
    startsSeries = false,
    tags = [],
    tagLinkPrefix = '',
    onRemoveTag,
    cursored = false,
  },
  ref,
) {
  const openEditor = useExpenseEditor()
  const costPerUse =
    expense.actual_uses != null
      ? expense.actual_uses > 0
        ? `About ${formatCostPerUse(expense.amount, expense.currency, expense.actual_uses)}`
        : '0 uses yet'
      : expense.planned_uses
        ? `Planned · ${formatCostPerUse(expense.amount, expense.currency, expense.planned_uses)}`
        : null
  const [editingAmount, setEditingAmount] = useState(false)
  const [editValue, setEditValue] = useState('')
  const [amountError, setAmountError] = useState(false)
  const [editingDescription, setEditingDescription] = useState(false)
  const [editDescValue, setEditDescValue] = useState('')
  const [duplicating, setDuplicating] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)
  const descInputRef = useRef<HTMLInputElement>(null)
  const confirmTimerRef = useRef<ReturnType<typeof setTimeout>>(null)
  const confirmRef = useRef<HTMLDivElement>(null)
  const offersStopRecurring = Boolean(expense.source_expense_id && onStopRecurring)
  const asksBeforeDelete = offersStopRecurring || startsSeries

  const startEditing = useCallback(() => {
    setEditValue(centsToDollars(expense.amount))
    setAmountError(false)
    setEditingAmount(true)
    requestAnimationFrame(() => inputRef.current?.select())
  }, [expense.amount])

  const saveAmount = useCallback(async () => {
    const cents = parseAmount(editValue)
    if (editValue.trim() === '' || cents === expense.amount) {
      setEditingAmount(false)
      return
    }
    if (cents === null || cents < 0) {
      setAmountError(true)
      return
    }
    setEditingAmount(false)
    await onUpdateAmount(expense.id, cents)
  }, [editValue, expense.id, expense.amount, onUpdateAmount])

  const startEditingDescription = useCallback(() => {
    setEditDescValue(expense.description ?? '')
    setEditingDescription(true)
    requestAnimationFrame(() => descInputRef.current?.select())
  }, [expense.description])

  const saveDescription = useCallback(async () => {
    setEditingDescription(false)
    const trimmed = editDescValue.trim()
    if (trimmed === (expense.description ?? '')) return
    await onUpdateDescription?.(expense.id, trimmed)
  }, [editDescValue, expense.id, expense.description, onUpdateDescription])

  const startConfirm = useCallback(() => {
    setConfirming(true)
    confirmTimerRef.current = setTimeout(() => setConfirming(false), asksBeforeDelete ? 5000 : 3000)
  }, [asksBeforeDelete])

  const cancelConfirm = useCallback(() => {
    setConfirming(false)
    if (confirmTimerRef.current) clearTimeout(confirmTimerRef.current)
  }, [])

  const confirmDelete = useCallback(async () => {
    if (confirmTimerRef.current) clearTimeout(confirmTimerRef.current)
    setConfirming(false)
    await onDelete(expense.id)
  }, [expense.id, onDelete])

  const confirmStopRecurring = useCallback(async () => {
    if (confirmTimerRef.current) clearTimeout(confirmTimerRef.current)
    setConfirming(false)
    await onStopRecurring?.(expense)
  }, [expense, onStopRecurring])

  const runDuplicate = useCallback(async () => {
    if (duplicating || !onDuplicate) return
    setDuplicating(true)
    try {
      await onDuplicate(expense)
    } finally {
      setDuplicating(false)
    }
  }, [duplicating, onDuplicate, expense])

  // The keyboard handle is created once and reads the latest callbacks/state
  // through this ref, so the exposed handle identity stays stable.
  const apiRef = useRef({
    startEditing,
    startConfirm,
    confirmDelete,
    cancelConfirm,
    runDuplicate,
    confirming,
  })
  apiRef.current = {
    startEditing,
    startConfirm,
    confirmDelete,
    cancelConfirm,
    runDuplicate,
    confirming,
  }

  useImperativeHandle(
    ref,
    () => ({
      startEdit: () => apiRef.current.startEditing(),
      startConfirmDelete: () => apiRef.current.startConfirm(),
      confirmDelete: () => void apiRef.current.confirmDelete(),
      cancelConfirm: () => apiRef.current.cancelConfirm(),
      isConfirming: () => apiRef.current.confirming,
      duplicate: () => void apiRef.current.runDuplicate(),
    }),
    [],
  )

  useEffect(() => {
    return () => {
      if (confirmTimerRef.current) clearTimeout(confirmTimerRef.current)
    }
  }, [])

  useEffect(() => {
    if (!confirming) return
    function handleClick(e: MouseEvent) {
      if (confirmRef.current && !confirmRef.current.contains(e.target as Node)) {
        cancelConfirm()
      }
    }
    document.addEventListener('mousedown', handleClick)
    return () => document.removeEventListener('mousedown', handleClick)
  }, [confirming, cancelConfirm])

  return (
    <div
      id={`expense-${expense.id}`}
      data-kbd-item-id={expense.id}
      tabIndex={-1}
      aria-current={cursored ? true : undefined}
      className={`flex items-center justify-between rounded-md border border-border-dim bg-bg-card px-4 py-3 transition-colors hover:border-border-glow target:border-neon-cyan ${cursored ? 'kbd-cursor' : ''}`}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        {category && <Badge label={category.name} color={category.color} />}
        {editingDescription ? (
          <input
            ref={descInputRef}
            type="text"
            value={editDescValue}
            maxLength={MAX_TEXT_LENGTH}
            onChange={(e) => setEditDescValue(e.target.value)}
            onBlur={saveDescription}
            onKeyDown={(e) => {
              if (e.key === 'Enter') saveDescription()
              if (e.key === 'Escape') setEditingDescription(false)
            }}
            className="w-32 border-b-2 border-neon-cyan bg-transparent text-sm text-text-primary outline-none"
            placeholder="add note"
          />
        ) : (
          <button
            onClick={
              openEditor
                ? () => openEditor(expense.id)
                : onUpdateDescription
                  ? startEditingDescription
                  : undefined
            }
            className={`min-w-0 break-words text-left text-sm ${expense.description ? 'text-text-secondary' : 'text-text-muted/50 italic'} ${onUpdateDescription || openEditor ? 'transition-opacity hover:opacity-70' : ''}`}
            title={openEditor ? 'Open expense details' : 'Click to edit description'}
          >
            {expense.description || 'add note'}
          </button>
        )}
        {expense.source_expense_id && (
          <span className="text-xs text-text-muted" title="Recurring">
            ↻
          </span>
        )}
        {tags.map((tag) => (
          <span key={tag} className="inline-flex items-center gap-0.5">
            <Link
              to={`${tagLinkPrefix}/lens/${encodeURIComponent(tag)}`}
              className="font-mono text-[11px] text-neon-violet/80 transition-colors hover:text-neon-violet"
            >
              +{tag}
            </Link>
            {onRemoveTag && (
              <button
                type="button"
                onClick={() => void onRemoveTag(expense.id, tag)}
                aria-label={`Remove tag ${tag}`}
                className="px-0.5 text-[10px] text-text-muted/50 transition-colors hover:text-red-400"
              >
                ✕
              </button>
            )}
          </span>
        ))}
        {(expense.buy_again || costPerUse) && (
          <button
            type="button"
            disabled={!openEditor}
            onClick={() => openEditor?.(expense.id)}
            className="flex basis-full flex-wrap items-center gap-x-2 text-left font-mono text-[11px] text-text-secondary enabled:transition-colors enabled:hover:text-neon-cyan"
          >
            {expense.buy_again && (
              <span className={buyAgainTone[expense.buy_again]}>
                {reviewLabel[expense.buy_again]}
              </span>
            )}
            {expense.buy_again && costPerUse && <span aria-hidden="true">·</span>}
            {costPerUse && <span>{costPerUse}</span>}
          </button>
        )}
      </div>
      <div className="ml-2 flex shrink-0 items-center gap-2">
        {editingAmount ? (
          <div className="flex flex-col items-end">
            <input
              ref={inputRef}
              type="text"
              inputMode="decimal"
              value={editValue}
              onChange={(e) => {
                setEditValue(e.target.value)
                setAmountError(false)
              }}
              onBlur={saveAmount}
              onKeyDown={(e) => {
                if (e.key === 'Enter') saveAmount()
                if (e.key === 'Escape') setEditingAmount(false)
              }}
              aria-invalid={amountError}
              className={`w-24 border-b-2 bg-transparent text-right font-mono text-base font-semibold text-text-primary outline-none ${amountError ? 'border-neon-amber' : 'border-neon-cyan'}`}
            />
            {amountError && (
              <p role="alert" className="mt-1 text-xs text-neon-amber">
                {AMOUNT_HELP}
              </p>
            )}
          </div>
        ) : (
          <button
            onClick={startEditing}
            className="cursor-text transition-opacity hover:opacity-70"
            title="Click to edit amount"
          >
            <AmountDisplay amount={expense.amount} currency={expense.currency} size="sm" />
          </button>
        )}
        {onDuplicate && !openEditor && (
          <button
            onClick={runDuplicate}
            disabled={duplicating}
            className={`transition-colors ${duplicating ? 'text-neon-cyan/50' : 'text-text-muted/60 hover:text-neon-cyan'}`}
            aria-label="Duplicate expense"
          >
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
              <rect
                x="5"
                y="5"
                width="9"
                height="9"
                rx="1.5"
                stroke="currentColor"
                strokeWidth="1.5"
              />
              <path
                d="M11 5V3.5A1.5 1.5 0 0 0 9.5 2h-6A1.5 1.5 0 0 0 2 3.5v6A1.5 1.5 0 0 0 3.5 11H5"
                stroke="currentColor"
                strokeWidth="1.5"
              />
            </svg>
          </button>
        )}
        {confirming ? (
          <div ref={confirmRef} className="flex items-center gap-1.5">
            <span className="text-xs text-red-400">
              {startsSeries ? 'Delete and stop repeating?' : 'Delete?'}
            </span>
            <button
              onClick={confirmDelete}
              className="rounded px-1.5 py-0.5 text-xs font-medium text-red-400 transition-colors hover:bg-red-400/15"
            >
              {offersStopRecurring ? 'This month' : 'Yes'}
            </button>
            {offersStopRecurring && (
              <button
                onClick={confirmStopRecurring}
                className="rounded px-1.5 py-0.5 text-xs font-medium text-red-400 transition-colors hover:bg-red-400/15"
                title="Delete this month and stop it repeating"
              >
                This &amp; future
              </button>
            )}
            <button
              onClick={cancelConfirm}
              className="rounded px-1.5 py-0.5 text-xs text-text-muted transition-colors hover:bg-bg-elevated"
            >
              No
            </button>
          </div>
        ) : openEditor ? (
          <button
            type="button"
            onClick={() => openEditor(expense.id)}
            className="grid size-11 place-items-center rounded-md text-text-secondary hover:bg-bg-elevated hover:text-neon-cyan"
            aria-label="Expense actions"
          >
            ⋯
          </button>
        ) : (
          <button
            onClick={asksBeforeDelete ? startConfirm : confirmDelete}
            className="text-red-400/60 transition-colors hover:text-red-400"
            aria-label="Delete expense"
          >
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
              <path
                d="M12 4L4 12M4 4l8 8"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
              />
            </svg>
          </button>
        )}
      </div>
    </div>
  )
})
