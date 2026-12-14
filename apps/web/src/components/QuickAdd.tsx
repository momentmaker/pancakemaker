import { useState, useCallback, useEffect, useMemo, useRef, useId } from 'react'
import { Modal } from './Modal'
import { Button } from './Button'
import { FormInput, FormSelect } from './FormInput'
import { BuyAgainPicker } from './ExpenseReviewControls'
import { formatCostPerUse, parseUseCount, type BuyAgain } from '../lib/expense-review'
import type { CategoryRow, PanelRow } from '../db/queries'
import type { NewExpenseInput } from '../db/save-expense'

export interface QuickAddPrefill {
  amount?: string
  description?: string
  categoryHint?: string
}

interface QuickAddProps {
  open: boolean
  onClose: () => void
  categories: CategoryRow[]
  onAdd: (data: NewExpenseInput) => Promise<void>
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
}

function pickDefaultPanel(panels: PanelRow[] | undefined, routeId: string): PanelRow | undefined {
  if (!panels) return undefined
  let fallback: PanelRow | undefined
  for (const p of panels) {
    if (p.route_id !== routeId || p.is_archived !== 0) continue
    if (p.is_default === 1) return p
    if (!fallback || p.sort_order < fallback.sort_order) fallback = p
  }
  return fallback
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
}: QuickAddProps) {
  const formId = useId()
  const rememberedCategoryId = categories.some((c) => c.id === defaultCategoryId)
    ? defaultCategoryId
    : undefined
  const initialCategoryId = lockedCategoryId ?? rememberedCategoryId ?? categories[0]?.id ?? ''
  const prefillAmount = prefill?.amount
  const prefillDescription = prefill?.description
  const categoryHint = prefill?.categoryHint

  const [amount, setAmount] = useState('')
  const [categoryId, setCategoryId] = useState(initialCategoryId)
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10))
  const [description, setDescription] = useState('')
  const [buyAgain, setBuyAgain] = useState<BuyAgain | null>(null)
  const [planned, setPlanned] = useState('')
  const [showMore, setShowMore] = useState(false)
  const [submitting, setSubmitting] = useState(false)

  const prevOpen = useRef(false)
  useEffect(() => {
    if (open && !prevOpen.current) {
      setAmount(prefillAmount ?? '')
      setCategoryId(initialCategoryId)
      setDate(new Date().toISOString().slice(0, 10))
      setDescription(prefillDescription ?? '')
      setBuyAgain(null)
      setPlanned('')
      setShowMore(!!prefillDescription)
    }
    prevOpen.current = open
  }, [open, initialCategoryId, prefillAmount, prefillDescription])

  const selectedCategory = useMemo(
    () => categories.find((c) => c.id === categoryId),
    [categories, categoryId],
  )

  const derivedPanel = useMemo(() => {
    if (fixedPanelId) return panels?.find((p) => p.id === fixedPanelId)
    if (!selectedCategory) return undefined
    return pickDefaultPanel(panels, selectedCategory.route_id)
  }, [fixedPanelId, panels, selectedCategory])

  const resolvedPanelId = fixedPanelId ?? derivedPanel?.id ?? ''
  const resolvedCurrency = fixedCurrency ?? derivedPanel?.currency ?? 'USD'
  const plannedUses = parseUseCount(planned, 1)
  const invalidPlan = planned !== '' && plannedUses === null
  const amountInCents = Math.round(parseFloat(amount) * 100)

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
        await onAdd({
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
    >
      <form onSubmit={handleSubmit} className="flex flex-col gap-4">
        <FormInput
          id={`${formId}-amount`}
          label="Amount"
          type="text"
          inputMode="decimal"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          placeholder="0.00"
          mono
          autoFocus={autoFocusField !== 'category'}
        />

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
            onChange={setCategoryId}
            options={categoryOptions}
            autoFocus={autoFocusField === 'category'}
          />
        )}

        <FormInput
          id={`${formId}-date`}
          label="Date"
          type="date"
          value={date}
          onChange={(e) => setDate(e.target.value)}
        />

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
            disabled={submitting || !amount || !categoryId || !resolvedPanelId || invalidPlan}
          >
            {submitting ? 'Adding...' : 'Add'}
          </Button>
        </div>
      </form>
    </Modal>
  )
}
