import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useDatabase } from '../db/DatabaseContext'
import { expenseOccurrenceKey } from '@pancakemaker/ledger/expense-key'
import type { Database } from '@pancakemaker/ledger/interface'
import {
  getCategoriesByRoute,
  getPanelsByRoute,
  type CategoryRow,
  type PanelRow,
} from '@pancakemaker/ledger/queries'
import { findReceiptMatches, getVendorHistory, type ReceiptMatch } from '../db/receipt-matches'
import { getReceipt, isInReview, type ReceiptRow } from '@pancakemaker/ledger/receipts'
import { saveNewExpense, type NewExpenseInput } from '@pancakemaker/ledger/save-expense'
import { useAppState, type AppState } from '../hooks/useAppState'
import { useUndo } from '../hooks/useUndo'
import { formatCurrency } from '@pancakemaker/ledger/format'
import { localDateString } from '@pancakemaker/ledger/month'
import {
  confirmedDetails,
  receiptDescription,
  suggestCategoryId,
  totalIn,
  unclearFields,
  type Rates,
} from '../lib/receipt-draft'
import { getRatesOn } from '../lib/receipt-rates'
import { linkReceipt } from '../sync/receipt-upload'
import { scanReceipt } from '../sync/receipt-scan'
import { useSync } from '../sync/SyncContext'
import { waitingReceipts, type WaitingReceipt } from '../sync/waiting-receipts'
import { Button } from './Button'
import { Modal } from './Modal'
import { QuickAdd } from './QuickAdd'
import { ReceiptViewer } from './ReceiptViewer'

interface ReceiptFormProps {
  id: string
  scanning: boolean
  onClose: () => void
}

const LINKED = 'This receipt is already attached to an expense, so nothing was saved.'
const REMOVED = 'This receipt was removed, so nothing was saved.'

// The form holds the receipt as it was when opened. Another device may have used it since.
async function recheck(
  db: Database,
  id: string,
): Promise<{ row: ReceiptRow | null } | { problem: string }> {
  // The file is read first: a finishing upload writes the row before it drops the file.
  const file = await waitingReceipts.get(id)
  const row = await getReceipt(db, id)
  if (row?.deleted_at || (!row && !file)) return { problem: REMOVED }
  const isFree = row ? await isInReview(db, id) : !file?.expenseKey
  if (!isFree) return { problem: LINKED }
  return { row }
}

interface Draft {
  row: ReceiptRow | null
  file?: WaitingReceipt
  problem: string | null
  categories: CategoryRow[]
  panels: PanelRow[]
  categoryId: string
  rates: Rates
  matches: ReceiptMatch[]
}

async function loadDraft(
  db: Database,
  app: AppState,
  id: string,
  scanning: boolean,
  onScanned: () => void,
): Promise<Draft> {
  const routes = [app.personalRouteId, app.businessRouteId]
  const categories = (await Promise.all(routes.map((r) => getCategoriesByRoute(db, r)))).flat()
  const panels = (await Promise.all(routes.map((r) => getPanelsByRoute(db, r)))).flat()
  const file = await waitingReceipts.get(id)
  let row = await getReceipt(db, id)
  let problem: string | null = null
  if (file) problem = file.problem ?? 'Waiting to upload. You can add the expense now.'
  else if (row?.scan_status === 'failed') problem = 'Couldn’t read this one'
  else if (row?.scan_status === 'none' && !scanning) {
    problem = 'This receipt wasn’t scanned. Fill in the details.'
  }
  if (row?.scan_status === 'none' && scanning) {
    problem = await scanReceipt(db, app, id)
    onScanned()
    row = await getReceipt(db, id)
  }

  const foreign = row?.currency && panels.some((p) => p.currency !== row.currency)
  const rates: Rates =
    foreign && row?.receipt_date
      ? await getRatesOn(row.receipt_date, row.currency!)
      : new Map<string, number>()
  const waitingKeys = (await waitingReceipts.list(app.userId)).flatMap((w) => w.expenseKey ?? [])
  return {
    row,
    file,
    problem,
    categories,
    panels,
    rates,
    categoryId: row
      ? suggestCategoryId(row, categories, app.businessRouteId, await getVendorHistory(db))
      : '',
    matches: row ? await findReceiptMatches(db, app.userId, row, rates, waitingKeys) : [],
  }
}

export function ReceiptForm({ id, scanning, onClose }: ReceiptFormProps): ReactNode {
  const db = useDatabase()
  const app = useAppState()
  const { notifyLocalChange, triggerSync, markPending } = useSync()
  const undo = useUndo()
  const [draft, setDraft] = useState<Draft | null>(null)
  const [problem, setProblem] = useState('')
  const [attaching, setAttaching] = useState(false)
  // Adding and attaching both use up the receipt, so only one of them may start.
  const claimed = useRef(false)

  function changed(tables: string[]): void {
    markPending()
    notifyLocalChange(tables)
    void triggerSync()
  }

  useEffect(() => {
    let active = true
    // Called even if the form has closed: the scan is saved and other views must show it.
    loadDraft(db, app, id, scanning, () => changed(['receipts']))
      .then((next) => {
        if (active) setDraft(next)
      })
      .catch((error: unknown) => {
        console.error('Couldn’t open the receipt', error)
        if (active) setProblem('Couldn’t open this receipt. It’s still in Receipts to review.')
      })
    return () => {
      active = false
    }
    // Loads once per receipt. A sync that arrives while the form is open must not refill it.
  }, [id])

  if (!draft) {
    return (
      <Modal open onClose={onClose} title="Add Expense">
        <p role={problem ? 'alert' : 'status'} className="text-sm text-text-secondary">
          {problem || 'Reading your receipt…'}
        </p>
      </Modal>
    )
  }

  const { row, file, matches, rates, problem: draftProblem } = draft

  function release(): void {
    claimed.current = false
    setAttaching(false)
  }

  async function add(data: NewExpenseInput): Promise<void | false> {
    claimed.current = true
    setProblem('')
    let current
    let expense
    try {
      current = await recheck(db, id)
      if ('problem' in current) {
        setProblem(current.problem)
        release()
        return false
      }
      expense = await saveNewExpense(db, app.userId, data)
    } catch (error) {
      claimed.current = false
      throw error
    }
    try {
      const details = current.row ? confirmedDetails(current.row, data) : {}
      await linkReceipt(db, app.userId, id, expenseOccurrenceKey(expense), details)
    } catch (error) {
      // The expense is saved, so the form must close or a second tap would add it twice.
      console.error('Couldn’t attach the receipt', error)
      undo?.offerUndo({
        message: 'Expense added. Its receipt is still in Receipts to review.',
      })
    }
    changed(['expenses', 'receipts'])
  }

  async function attach(match: ReceiptMatch): Promise<void> {
    if (claimed.current) return
    claimed.current = true
    setAttaching(true)
    setProblem('')
    let previousKey: string | null
    try {
      const current = await recheck(db, id)
      if ('problem' in current) {
        setProblem(current.problem)
        release()
        return
      }
      previousKey = current.row?.expense_key ?? null
      await linkReceipt(db, app.userId, id, match.expense_key)
    } catch (error) {
      console.error('Couldn’t attach the receipt', error)
      setProblem('Couldn’t attach this receipt. Try again.')
      release()
      return
    }
    changed(['receipts'])
    undo?.offerUndo({
      message: 'Receipt attached',
      undo: async () => {
        await linkReceipt(db, app.userId, id, previousKey)
        changed(['receipts'])
      },
    })
    onClose()
  }

  const unclear = row ? unclearFields(row) : new Set<string>()
  const knownTotal = row?.total != null && row.currency !== null
  function view(typed: { cents: number; currency: string }): ReactNode {
    const isForeign = knownTotal && row.currency !== typed.currency
    return (
      <>
        {(problem || draftProblem) && (
          <p role={problem ? 'alert' : undefined} className="text-xs text-neon-amber">
            {problem || draftProblem}
          </p>
        )}
        {matches.length > 0 && (
          <section className="space-y-2 rounded-md border border-neon-cyan/40 p-3">
            <h3 className="text-xs font-medium text-text-secondary">Already added?</h3>
            {matches.map((match) => (
              <div key={match.id} className="space-y-1">
                <p className="text-sm">
                  {match.description || match.category_name} ·{' '}
                  {formatCurrency(match.amount, match.currency)} · {match.date}
                </p>
                <Button type="button" disabled={attaching} onClick={() => void attach(match)}>
                  Attach to this expense
                </Button>
              </div>
            ))}
            <p className="text-xs text-text-muted">Or add it as a new expense.</p>
          </section>
        )}
        <ReceiptViewer
          id={id}
          waiting={file}
          alt={`Receipt from ${row?.vendor ?? 'this purchase'}`}
          amount={isForeign ? row.total : typed.cents}
          heightClass="max-h-72 sm:max-h-[65vh]"
        />
        {knownTotal && (
          <p className="font-mono text-xs text-text-secondary">
            Receipt total {formatCurrency(row.total!, row.currency!)}
          </p>
        )}
        {row?.total != null && row.currency === null && (
          <p className="text-xs text-neon-amber">
            The receipt says {(row.total / 100).toFixed(2)}, but not in which currency.
          </p>
        )}
      </>
    )
  }

  return (
    <QuickAdd
      open
      onClose={onClose}
      categories={draft.categories}
      panels={draft.panels}
      personalRouteId={app.personalRouteId}
      onAdd={add}
      prefill={{ description: row ? receiptDescription(row) : undefined }}
      receipt={{
        view,
        busy: attaching,
        currency: row?.currency ?? null,
        categoryId: draft.categoryId,
        date: row?.receipt_date ?? localDateString(),
        amountIn:
          row && knownTotal
            ? (currency) => {
                const cents = totalIn(row, currency, rates)
                return cents === null ? '' : (cents / 100).toFixed(2)
              }
            : null,
        unclear: new Set([
          ...(unclear.has('total') || unclear.has('currency') ? (['amount'] as const) : []),
          ...(unclear.has('date') ? (['date'] as const) : []),
        ]),
      }}
    />
  )
}
