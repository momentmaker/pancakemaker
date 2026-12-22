import {
  useState,
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useId,
  type ReactNode,
} from 'react'
import { Modal } from './Modal'
import { Button } from './Button'
import { AddReceiptButton } from './AddReceiptButton'
import { FormInput, FormSelect } from './FormInput'
import { BuyAgainPicker } from './ExpenseReviewControls'
import { pickDefaultPanel } from '../lib/default-panel'
import { formatCostPerUse, parseUseCount, type BuyAgain } from '../lib/expense-review'
import type { CategoryRow, PanelRow } from '../db/queries'
import type { NewExpenseInput } from '../db/save-expense'

export interface QuickAddPrefill {
  amount?: string
  description?: string
  categoryHint?: string
}

export interface QuickAddReceipt {
  view: ReactNode
  busy: boolean
  currency: string | null
  categoryId: string
  date: string
  amountIn: ((currency: string) => string) | null
  unclear: ReadonlySet<'amount' | 'date'>
}

interface QuickAddProps {
  open: boolean
  onClose: () => void
  categories: CategoryRow[]
  // false: nothing was saved, so the form stays open.
  onAdd: (data: NewExpenseInput) => Promise<void | false>
  panelId?: string
  currency?: string
  recurring?: boolean
  panels?: PanelRow[]
  lockedCategoryId?: string
  defaultCategoryId?: string
  personalRouteId?: string
  autoFocusField?: 'amount' | 'category'
  prefill?: QuickAddPrefill
  routeLabel?: string
  receipt?: QuickAddReceipt
}

export function QuickAdd({
  open,
  onClose,
  categories,
  onAdd,
  panelId: fixedPanelId,
  currency: fixedCurrency,
  recurring,
  panels,
  lockedCategoryId,
  defaultCategoryId,
  personalRouteId,
  autoFocusField = 'amount',
  prefill,
  routeLabel,
  receipt,
}: QuickAddProps) {
  const formId = useId()
  const rememberedCategoryId = categories.some((c) => c.id === defaultCategoryId)
    ? defaultCategoryId
    : undefined
  const initialCategoryId = receipt
    ? receipt.categoryId
    : (lockedCategoryId ?? rememberedCategoryId ?? categories[0]?.id ?? '')
  const prefillAmount = prefill?.amount
  const prefillDescription = prefill?.description
  const categoryHint = prefill?.categoryHint

  const [amount, setAmount] = useState('')
  // The currency the amount was typed or estimated in, and whether the user has left it alone.
  const [amountCurrency, setAmountCurrency] = useState<string | null>(null)
  const [untouched, setUntouched] = useState(true)
  const [categoryId, setCategoryId] = useState(initialCategoryId)
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10))
  const [description, setDescription] = useState('')
  const [buyAgain, setBuyAgain] = useState<BuyAgain | null>(null)
  const [planned, setPlanned] = useState('')
  const [showMore, setShowMore] = useState(false)
  const [submitting, setSubmitting] = useState(false)

  const panelFor = useCallback(
    (id: string) => {
      if (fixedPanelId) return panels?.find((p) => p.id === fixedPanelId)
      const category = categories.find((c) => c.id === id)
      return category && pickDefaultPanel(panels, category.route_id, receipt?.currency)
    },
    [fixedPanelId, panels, categories, receipt?.currency],
  )
  // Null until a panel or the receipt says which currency it is.
  const knownCurrencyFor = useCallback(
    (id: string) => fixedCurrency ?? panelFor(id)?.currency ?? receipt?.currency ?? null,
    [fixedCurrency, panelFor, receipt?.currency],
  )
  const derivedPanel = useMemo(() => panelFor(categoryId), [panelFor, categoryId])
  const resolvedPanelId = fixedPanelId ?? derivedPanel?.id ?? ''
  const knownCurrency = knownCurrencyFor(categoryId)
  const resolvedCurrency = knownCurrency ?? 'USD'

  // A layout effect, so a scanned receipt is never drawn with empty fields.
  const prevOpen = useRef(false)
  useLayoutEffect(() => {
    if (open && !prevOpen.current) {
      const currency = knownCurrencyFor(initialCategoryId)
      const estimate = currency === null ? undefined : receipt?.amountIn?.(currency)
      setAmount(estimate ?? prefillAmount ?? '')
      setAmountCurrency(currency)
      setUntouched(true)
      setCategoryId(initialCategoryId)
      setDate(receipt?.date ?? new Date().toISOString().slice(0, 10))
      setDescription(prefillDescription ?? '')
      setBuyAgain(null)
      setPlanned('')
      setShowMore(!!prefillDescription)
    }
    prevOpen.current = open
  }, [open, initialCategoryId, prefillAmount, prefillDescription, receipt, knownCurrencyFor])

  function typeAmount(value: string): void {
    setAmount(value)
    setAmountCurrency(knownCurrency)
    setUntouched(false)
  }

  // A number meant for one currency is wrong in another, so only an untouched estimate survives.
  function changeCategory(next: string): void {
    setCategoryId(next)
    const currency = knownCurrencyFor(next)
    if (!receipt || currency === null || currency === amountCurrency) return
    setAmountCurrency(currency)
    if (amountCurrency === null) return
    setAmount(untouched ? (receipt.amountIn?.(currency) ?? '') : '')
  }

  const plannedUses = parseUseCount(planned, 1)
  const invalidPlan = planned !== '' && plannedUses === null
  const amountInCents = Math.round(parseFloat(amount) * 100)
  const estimated = untouched && amount !== '' && Boolean(receipt?.amountIn)

  const showRouteMarkers = useMemo(() => {
    if (!personalRouteId) return false
    const routeIds = new Set(categories.map((c) => c.route_id))
    return routeIds.size > 1
  }, [categories, personalRouteId])

  const reset = useCallback(() => {
    setAmount('')
    setCategoryId(lockedCategoryId ?? categories[0]?.id ?? '')
    setDate(new Date().toISOString().slice(0, 10))
    setDescription('')
    setBuyAgain(null)
    setPlanned('')
    setShowMore(false)
  }, [categories, lockedCategoryId])

  const handleSubmit = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault()
      if (
        isNaN(amountInCents) ||
        amountInCents <= 0 ||
        !categoryId ||
        !resolvedPanelId ||
        invalidPlan
      )
        return

      setSubmitting(true)
      try {
        const saved = await onAdd({
          panelId: resolvedPanelId,
          categoryId,
          amount: amountInCents,
          currency: resolvedCurrency,
          date,
          description: description || undefined,
          ...(buyAgain === null && plannedUses === null
            ? {}
            : { review: { buy_again: buyAgain, planned_uses: plannedUses } }),
        })
        if (saved === false) return
        reset()
        onClose()
      } finally {
        setSubmitting(false)
      }
    },
    [
      amountInCents,
      categoryId,
      resolvedPanelId,
      resolvedCurrency,
      date,
      description,
      buyAgain,
      plannedUses,
      invalidPlan,
      onAdd,
      onClose,
      reset,
    ],
  )

  const categoryOptions = categories.map((c) => ({
    value: c.id,
    label: c.name,
    meta: showRouteMarkers ? (c.route_id === personalRouteId ? 'p' : 'b') : undefined,
  }))

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={routeLabel ? `Add Expense · ${routeLabel}` : 'Add Expense'}
      wide={Boolean(receipt)}
    >
      <div className={receipt ? 'grid gap-4 sm:grid-cols-2' : ''}>
        {receipt && <aside className="space-y-3">{receipt.view}</aside>}
        <form onSubmit={handleSubmit} className="flex flex-col gap-4">
          {!receipt && !fixedPanelId && !lockedCategoryId && (
            <AddReceiptButton onChosen={onClose} />
          )}
          <FormInput
            id={`${formId}-amount`}
            label={receipt && knownCurrency ? `Amount (${knownCurrency})` : 'Amount'}
            type="text"
            inputMode="decimal"
            value={amount}
            onChange={(e) => typeAmount(e.target.value)}
            placeholder="0.00"
            mono
            autoFocus={autoFocusField !== 'category'}
            aria-invalid={receipt?.unclear.has('amount')}
            className={receipt?.unclear.has('amount') ? 'border-neon-amber' : ''}
          />
          {receipt?.unclear.has('amount') && <Hint>Check the amount. It was hard to read.</Hint>}
          {receipt?.currency && receipt.currency !== resolvedCurrency && (
            <Hint>
              {estimated
                ? 'Estimated. Change it to what your card was charged.'
                : 'Enter what your card was charged.'}
            </Hint>
          )}

          {categoryHint && (
            <p className="text-xs text-neon-amber">
              Couldn't pick a category from #{categoryHint} — choose one below.
            </p>
          )}
          {lockedCategoryId ? (
            <div>
              <label className="mb-1 block text-xs font-medium text-text-muted">Category</label>
              <div className="rounded-md border border-border-dim bg-bg-elevated px-3 py-2 text-sm text-text-secondary">
                {categories.find((c) => c.id === lockedCategoryId)?.name ?? 'Unknown'}
              </div>
            </div>
          ) : (
            <FormSelect
              id={`${formId}-category`}
              label="Category"
              value={categoryId}
              onChange={changeCategory}
              options={categoryOptions}
              placeholder={receipt && 'Choose a category'}
              autoFocus={autoFocusField === 'category'}
            />
          )}

          <FormInput
            id={`${formId}-date`}
            label="Date"
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
            aria-invalid={receipt?.unclear.has('date')}
            className={receipt?.unclear.has('date') ? 'border-neon-amber' : ''}
          />
          {receipt?.unclear.has('date') && <Hint>Check the date. It was hard to read.</Hint>}

          {!showMore && (
            <button
              type="button"
              onClick={() => setShowMore(true)}
              className="self-start text-xs text-text-muted transition-colors hover:text-neon-cyan"
            >
              + More details
            </button>
          )}

          {showMore && (
            <>
              <FormInput
                id={`${formId}-description`}
                label="Description"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Optional note"
              />
              <div className="space-y-3 rounded-md border border-border-dim bg-bg-card/60 p-3">
                <BuyAgainPicker value={buyAgain} onChange={setBuyAgain} />
                <FormInput
                  id={`${formId}-planned-uses`}
                  label={
                    (recurring ?? Boolean(derivedPanel?.recurrence_type))
                      ? 'How many times do you expect to use it during this billing period?'
                      : 'How many times do you expect to use it?'
                  }
                  inputMode="numeric"
                  placeholder="Optional"
                  value={planned}
                  aria-invalid={invalidPlan}
                  mono
                  onChange={(event) => setPlanned(event.target.value)}
                />
                {invalidPlan && (
                  <p className="text-xs text-neon-amber">Enter a whole number above zero.</p>
                )}
                {plannedUses !== null && amountInCents > 0 && Number.isFinite(amountInCents) && (
                  <p className="font-mono text-xs text-neon-cyan">
                    {formatCostPerUse(amountInCents, resolvedCurrency, plannedUses)} if you use it{' '}
                    {plannedUses} {plannedUses === 1 ? 'time' : 'times'}
                  </p>
                )}
              </div>
            </>
          )}

          <div className="flex justify-end gap-2 pt-2">
            <Button variant="ghost" type="button" onClick={onClose}>
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={
                submitting ||
                receipt?.busy ||
                !amount ||
                !categoryId ||
                !resolvedPanelId ||
                invalidPlan
              }
            >
              {submitting ? 'Adding...' : 'Add'}
            </Button>
          </div>
        </form>
      </div>
    </Modal>
  )
}

function Hint({ children }: { children: ReactNode }) {
  return <p className="text-xs text-neon-amber">{children}</p>
}
