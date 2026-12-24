import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import {
  changeRecurrenceDay,
  editExpense,
  duplicateExpense,
  removeExpense,
  removeRecurringSeries,
  startsSeries,
  getEditableExpense,
  getMonthlySeries,
  belongsToSeries,
  type EditableExpense,
  type MonthlySeries,
} from '@pancakemaker/ledger/expense-actions'
import { expenseOccurrenceKey } from '@pancakemaker/ledger/expense-key'
import {
  getCategoriesByRoute,
  getPanelsByRoute,
  type CategoryRow,
  type PanelRow,
} from '@pancakemaker/ledger/queries'
import { useDatabase } from '../db/DatabaseContext'
import { useRoutePrefix } from '../demo/demo-context'
import { useAppState } from '../hooks/useAppState'
import { useUndo, type UndoEntry } from '../hooks/useUndo'
import { formatDate } from '../lib/ai-values'
import { useSync } from '../sync/SyncContext'
import { saveExpenseReview, type ExpenseReviewPatch } from '@pancakemaker/ledger/expense-reviews'
import { AMOUNT_HELP, parseAmount } from '@pancakemaker/ledger/amount'
import { formatMonth } from '@pancakemaker/ledger/month'
import { nextMonthlyDate } from '@pancakemaker/ledger/recurring-generator'
import { MAX_RECURRENCE_DAY } from '@pancakemaker/ledger/series-rules'
import { Button } from './Button'
import { ExpenseReceipts } from './ExpenseReceipts'
import { ExpenseReviewControls } from './ExpenseReviewControls'
import { FormInput } from './FormInput'
import { Modal } from './Modal'

interface EditorData {
  expense: EditableExpense
  series: MonthlySeries | null
  panels: PanelRow[]
  categories: CategoryRow[]
}

const selectClass =
  'block min-h-11 w-full rounded-md border border-border-dim bg-bg-primary px-3 py-2 text-base text-text-primary [color-scheme:dark] disabled:opacity-60'

/** Days that every month has, and the present one if it's later. */
function repeatDays(present: number): number[] {
  const days = Array.from({ length: MAX_RECURRENCE_DAY }, (_, index) => index + 1)
  return present > MAX_RECURRENCE_DAY ? [...days, present] : days
}

function ExpenseEditorForm({ data, onClose }: { data: EditorData; onClose: () => void }) {
  const { expense, series, panels, categories } = data
  const db = useDatabase()
  const { userId, personalRouteId } = useAppState()
  const { markPending, notifyLocalChange, triggerSync } = useSync()
  const undo = useUndo()
  const prefix = useRoutePrefix()
  const [amount, setAmount] = useState((expense.amount / 100).toFixed(2))
  const [note, setNote] = useState(expense.description ?? '')
  const [date, setDate] = useState(expense.date)
  const [panelId, setPanelId] = useState(expense.panel_id)
  const [categoryId, setCategoryId] = useState(expense.category_id)
  const [repeatDay, setRepeatDay] = useState(series?.day)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [review, setReview] = useState(expense)
  const busyRef = useRef(false)
  const recurring = belongsToSeries(expense)
  const isFirstOfSeries = startsSeries(expense, expense.panel_recurrence_type)
  const [confirmingRemoval, setConfirmingRemoval] = useState(false)
  const route = expense.route_id === personalRouteId ? 'personal' : 'business'
  const destinations = panels.filter(
    (panel) => !panel.is_archived && !panel.recurrence_type && panel.currency === expense.currency,
  )
  const panelChoices = panels.filter(
    (panel) => panel.id === expense.panel_id || (!recurring && destinations.includes(panel)),
  )
  const duplicates = destinations.filter((panel) => panel.route_id === expense.route_id)
  const duplicatePanel =
    duplicates.find((panel) => panel.id === expense.panel_id) ??
    duplicates.find((panel) => panel.is_default) ??
    duplicates[0]
  const ownerRoute = panelChoices.find((panel) => panel.id === panelId)?.route_id
  const matchingCategories = categories.filter((category) => category.route_id === ownerRoute)
  const [amountChecked, setAmountChecked] = useState(false)
  const cents = parseAmount(amount)
  const amountError = amountChecked && amount.trim() !== '' && cents === null
  const edited =
    cents !== expense.amount ||
    note.trim() !== (expense.description ?? '') ||
    date !== expense.date ||
    panelId !== expense.panel_id ||
    categoryId !== expense.category_id
  const newRepeatDay = repeatDay === series?.day ? undefined : repeatDay
  const changed = edited || newRepeatDay !== undefined

  function changedLedger() {
    markPending()
    notifyLocalChange(['expenses', 'tags', 'expense_tags'])
    void triggerSync()
  }

  async function run(operation: () => Promise<UndoEntry>) {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    setError('')
    try {
      const result = await operation()
      changedLedger()
      undo?.offerUndo({
        message: result.message,
        undo: async () => {
          await result.undo()
          changedLedger()
        },
      })
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Couldn’t save this change. Try again.')
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  function remove(): void {
    void run(() => removeExpense(db, userId, expense))
  }

  async function updateReview(change: ExpenseReviewPatch | 'increment') {
    if (busyRef.current) return false
    busyRef.current = true
    setBusy(true)
    setError('')
    try {
      const saved = await saveExpenseReview(db, userId, expense, change)
      setReview((previous) => ({
        ...previous,
        buy_again: saved.buy_again,
        planned_uses: saved.planned_uses,
        actual_uses: saved.actual_uses,
      }))
      markPending()
      notifyLocalChange(['expense_reviews'])
      void triggerSync()
      return true
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Couldn’t save this change. Try again.')
      return false
    } finally {
      busyRef.current = false
      setBusy(false)
    }
  }

  return (
    <Modal open title="Expense details" busy={busy} onClose={onClose}>
      <form
        className="space-y-3"
        onSubmit={(event) => {
          event.preventDefault()
          if (!changed || cents === null || !categoryId || !date) return
          void run(() =>
            newRepeatDay !== undefined && !edited
              ? changeRecurrenceDay(db, userId, expense, newRepeatDay)
              : editExpense(db, userId, expense, {
                  amount: cents,
                  description: note,
                  date,
                  panelId,
                  categoryId,
                  recurrenceDay: newRepeatDay,
                }),
          )
        }}
      >
        <fieldset disabled={busy} className="space-y-3">
          <div className="grid grid-cols-2 gap-3">
            <FormInput
              id="expense-editor-amount"
              label={`Amount (${expense.currency})`}
              value={amount}
              inputMode="decimal"
              aria-invalid={amountError}
              onChange={(event) => {
                setAmount(event.target.value)
                setAmountChecked(false)
              }}
              onBlur={() => setAmountChecked(true)}
            />
            <FormInput
              id="expense-editor-date"
              label="Date"
              type="date"
              className="[color-scheme:dark]"
              value={date}
              disabled={recurring}
              onChange={(event) => setDate(event.target.value)}
            />
          </div>
          {amountError && (
            <p role="alert" className="text-xs text-neon-amber">
              {AMOUNT_HELP}
            </p>
          )}
          <FormInput
            id="expense-editor-note"
            label="Note"
            value={note}
            onChange={(event) => setNote(event.target.value)}
          />
          <ExpenseReviewControls
            review={review}
            amount={expense.amount}
            currency={expense.currency}
            period={recurring ? formatMonth(expense.date.slice(0, 7)) : undefined}
            onChange={updateReview}
          />
          <ExpenseReceipts
            expenseKey={expenseOccurrenceKey(expense)}
            amount={expense.amount}
            currency={expense.currency}
          />
          <div className="grid grid-cols-2 gap-3">
            <div className="min-w-0 space-y-1 text-xs text-text-secondary">
              <label htmlFor="expense-editor-panel">{recurring ? 'Panel' : 'Move to panel'}</label>
              <select
                id="expense-editor-panel"
                className={selectClass}
                value={panelId}
                disabled={recurring}
                onChange={(event) => {
                  const panel = panelChoices.find((item) => item.id === event.target.value)
                  setPanelId(event.target.value)
                  if (panel?.route_id !== ownerRoute) setCategoryId('')
                }}
              >
                {panelChoices.map((panel) => (
                  <option key={panel.id} value={panel.id}>
                    {panel.route_id === personalRouteId ? 'Personal' : 'Business'} · {panel.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="min-w-0 space-y-1 text-xs text-text-secondary">
              <label htmlFor="expense-editor-category">Category</label>
              <select
                id="expense-editor-category"
                className={selectClass}
                required
                value={categoryId}
                onChange={(event) => setCategoryId(event.target.value)}
              >
                <option value="">Choose a category</option>
                {matchingCategories.map((category) => (
                  <option key={category.id} value={category.id}>
                    {category.name}
                  </option>
                ))}
              </select>
            </div>
          </div>
          {series && repeatDay !== undefined && (
            <div className="space-y-1 text-xs text-text-secondary">
              <label htmlFor="expense-editor-repeat-day">Repeats on day</label>
              <select
                id="expense-editor-repeat-day"
                aria-describedby="expense-editor-next-charge"
                className={selectClass}
                value={repeatDay}
                onChange={(event) => setRepeatDay(Number(event.target.value))}
              >
                {repeatDays(series.day).map((day) => (
                  <option key={day} value={day}>
                    {day}
                  </option>
                ))}
              </select>
              <p id="expense-editor-next-charge">
                Next charge: {formatDate(nextMonthlyDate(series.lastDate, repeatDay))}. Charges
                already added keep their dates.
              </p>
            </div>
          )}
          {recurring && !series && (
            <p className="text-xs text-text-secondary">
              Recurring expense · Edit the amount, note, or category.
            </p>
          )}
          {error && (
            <p role="alert" className="text-sm text-red-400">
              {error}
            </p>
          )}
          <Button
            className="min-h-11 w-full"
            type="submit"
            disabled={!changed || cents === null || !categoryId || !date}
          >
            Save changes
          </Button>
          {confirmingRemoval ? (
            <div className="space-y-2 border-t border-border-dim pt-3">
              <p role="alert" className="text-xs text-text-secondary">
                This is the first charge of its series. If you remove it, no new charges will be
                added. The later ones already added stay.
              </p>
              <div className="flex flex-wrap items-center justify-between gap-1">
                <Button
                  type="button"
                  variant="ghost"
                  className="min-h-10 px-2"
                  onClick={() => setConfirmingRemoval(false)}
                >
                  Keep it
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  className="min-h-10 px-2 text-red-400"
                  onClick={remove}
                >
                  Remove and stop repeating
                </Button>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-1 border-t border-border-dim pt-2">
              {duplicatePanel && (
                <Button
                  type="button"
                  variant="ghost"
                  className="min-h-10 px-2"
                  onClick={() =>
                    void run(() => duplicateExpense(db, userId, expense, duplicatePanel.id))
                  }
                >
                  Duplicate for today
                </Button>
              )}
              <Button
                type="button"
                variant="ghost"
                className="min-h-10 px-2 text-red-400"
                onClick={() => (isFirstOfSeries ? setConfirmingRemoval(true) : remove())}
              >
                {expense.source_expense_id ? 'Remove this occurrence' : 'Remove expense'}
              </Button>
              {expense.source_expense_id && (
                <Button
                  type="button"
                  variant="ghost"
                  className="min-h-10 px-2 text-red-400"
                  onClick={() => void run(() => removeRecurringSeries(db, userId, expense))}
                >
                  Remove this &amp; future
                </Button>
              )}
            </div>
          )}
          <Link
            to={`${prefix}/${route}/panel/${expense.panel_id}?month=${expense.date.slice(0, 7)}#expense-${expense.id}`}
            onClick={onClose}
            className="inline-flex min-h-9 items-center text-xs text-neon-cyan hover:underline"
          >
            Open {route === 'personal' ? 'Personal' : 'Business'} · {expense.panel_name} →
          </Link>
        </fieldset>
      </form>
    </Modal>
  )
}

export default function ExpenseEditor({ id, onClose }: { id: string; onClose: () => void }) {
  const db = useDatabase()
  const { userId, personalRouteId, businessRouteId } = useAppState()
  const [data, setData] = useState<EditorData | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    let active = true
    Promise.all([
      getEditableExpense(db, userId, id).then(async (expense) => ({
        expense,
        series: expense && (await getMonthlySeries(db, userId, expense)),
      })),
      getPanelsByRoute(db, personalRouteId, true),
      getPanelsByRoute(db, businessRouteId, true),
      getCategoriesByRoute(db, personalRouteId),
      getCategoriesByRoute(db, businessRouteId),
    ])
      .then(([loaded, personalPanels, businessPanels, personalCategories, businessCategories]) => {
        if (!active) return
        const { expense, series } = loaded
        if (!expense || expense.deleted_at) {
          setError('This expense is unavailable.')
          return
        }
        setData({
          expense,
          series,
          panels: [...personalPanels, ...businessPanels],
          categories: [...personalCategories, ...businessCategories],
        })
      })
      .catch(() => {
        if (active) setError('Couldn’t load this expense.')
      })
    return () => {
      active = false
    }
  }, [db, id, userId, personalRouteId, businessRouteId])

  if (data) return <ExpenseEditorForm data={data} onClose={onClose} />
  return (
    <Modal open title="Expense details" onClose={onClose}>
      <p role={error ? 'alert' : 'status'} className="text-sm text-text-secondary">
        {error || 'Loading expense…'}
      </p>
    </Modal>
  )
}
