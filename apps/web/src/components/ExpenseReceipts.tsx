import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { useDatabase } from '../db/DatabaseContext'
import {
  getExpenseReceipts,
  getReceipt,
  isInReview,
  type ReceiptRow,
} from '@pancakemaker/ledger/receipts'
import { useAppState } from '../hooks/useAppState'
import { useReceipts } from '../hooks/useReceipts'
import { useUndo } from '../hooks/useUndo'
import { useUnlinkedReceipts, withoutStored } from '../hooks/useUnlinkedReceipts'
import { formatAdded, formatCurrency } from '@pancakemaker/ledger/format'
import { useScanChoice } from '../lib/receipt-consent'
import { receiptDescription, receiptSummary } from '../lib/receipt-draft'
import { scanIfChosen } from '../sync/receipt-scan'
import { linkReceipt } from '../sync/receipt-upload'
import { useSync } from '../sync/SyncContext'
import { Button } from './Button'
import { ReceiptFileButton } from './ReceiptFileButton'
import { ReceiptViewer } from './ReceiptViewer'

interface ExpenseReceiptsProps {
  expenseKey: string
  amount: number
  currency: string
}

export function ExpenseReceipts({ expenseKey, amount, currency }: ExpenseReceiptsProps): ReactNode {
  const db = useDatabase()
  const receipts = useReceipts()
  const app = useAppState()
  const undo = useUndo()
  const tray = useUnlinkedReceipts()
  const { tableVersions, notifyLocalChange, triggerSync, markPending } = useSync()
  const version = tableVersions['receipts'] ?? 0
  const [rows, setRows] = useState<ReceiptRow[]>([])
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const [removing, setRemoving] = useState<string[]>([])
  const [attaching, setAttaching] = useState(false)
  const claimed = useRef(false)
  const heading = useRef<HTMLHeadingElement>(null)
  const [scanning, setScanning] = useState<string[]>([])
  const scansRunning = useRef(new Set<string>())
  const scanChoice = useScanChoice(app.userId)

  useEffect(() => {
    let active = true
    getExpenseReceipts(db, expenseKey)
      .then((next) => {
        if (active) setRows(next)
      })
      .catch((error: unknown) => console.error('Couldn’t load receipts', error))
    return () => {
      active = false
    }
  }, [db, expenseKey, version])

  const waiting = withoutStored(receipts?.waiting ?? [], rows).filter(
    (file) => file.expenseKey === expenseKey,
  )
  const items = [
    ...rows.map((row) => ({ id: row.id, row, file: undefined })),
    ...waiting.map((file) => ({ id: file.id, row: undefined, file })),
  ]

  // The button that added or removed a receipt can be gone, which leaves focus on the body.
  useEffect(() => {
    if (document.activeElement === document.body) heading.current?.focus({ preventScroll: true })
  }, [items.length])

  if (!receipts) return null

  function changed(): void {
    markPending()
    notifyLocalChange(['receipts'])
    void triggerSync()
  }

  const canScan = receipts.signedIn && receipts.config?.scanning && scanChoice === 'on'

  async function scan(id: string): Promise<string | null> {
    scansRunning.current.add(id)
    setScanning((ids) => [...ids, id])
    const unscanned = await scanIfChosen(db, app, id)
    changed()
    scansRunning.current.delete(id)
    setScanning((ids) => ids.filter((other) => other !== id))
    return unscanned
  }

  async function scanAndReport(id: string): Promise<void> {
    if (scansRunning.current.has(id)) return
    setProblem('')
    const unscanned = await scan(id)
    if (unscanned) setProblem(unscanned)
  }

  async function add(files: File[]): Promise<void> {
    setBusy(true)
    setProblem('')
    const problems = new Set<string>()
    const added: string[] = []
    // Every file is stored before any is read, so that none waits only in memory.
    for (const file of files) {
      const stored = await receipts!.storeFile(file, expenseKey)
      if ('problem' in stored) problems.add(stored.problem)
      else added.push(stored.id)
      setProblem([...problems].join(' · '))
    }
    if (receipts!.config?.scanning) {
      for (const id of added) {
        const unscanned = await scan(id)
        if (unscanned) problems.add(unscanned)
        setProblem([...problems].join(' · '))
      }
    }
    setBusy(false)
  }

  async function attachFromTray(id: string): Promise<void> {
    if (claimed.current) return
    claimed.current = true
    setAttaching(true)
    setProblem('')
    try {
      // The list can be behind: another device may have used or removed this receipt.
      const row = await getReceipt(db, id)
      if (!row || row.deleted_at) {
        setProblem('This receipt was removed, so it wasn’t attached.')
      } else if (!(await isInReview(db, id))) {
        setProblem('This receipt is already attached to an expense.')
      } else {
        await linkReceipt(db, app.userId, id, expenseKey)
        changed()
        // Not awaited: the receipt is attached whether or not it can be read.
        if (canScan && row.scan_status === 'none') void scanAndReport(id)
        undo?.offerUndo({
          message: 'Receipt attached',
          undo: async () => {
            await linkReceipt(db, app.userId, id, row.expense_key)
            changed()
          },
        })
        return
      }
      notifyLocalChange(['receipts'])
    } catch (error) {
      console.error('Couldn’t attach the receipt', error)
      setProblem('Couldn’t attach this receipt. Try again.')
    } finally {
      claimed.current = false
      setAttaching(false)
    }
  }

  async function remove(id: string): Promise<void> {
    setProblem('')
    setRemoving((ids) => [...ids, id])
    try {
      await receipts!.removeReceipt(id)
    } catch (error) {
      console.error('Couldn’t remove the receipt', error)
      setProblem('Couldn’t remove the receipt. Try again.')
    } finally {
      setRemoving((ids) => ids.filter((other) => other !== id))
    }
  }

  const addControls = (
    <>
      {receipts.signedIn ? (
        <ReceiptFileButton
          label={busy ? 'Adding…' : 'Add receipt'}
          multiple
          disabled={busy}
          onFiles={(files) => void add(files)}
        />
      ) : (
        <Link to="/auth/login" className="text-xs text-neon-cyan hover:underline">
          Sign in to add receipts
        </Link>
      )}
      {tray.length > 0 && (
        <details>
          <summary className="min-h-11 cursor-pointer py-3 text-xs text-text-secondary">
            Use one from Receipts to review
          </summary>
          <ul className="space-y-1">
            {tray.map((row) => (
              <li key={row.id}>
                <Button
                  type="button"
                  variant="ghost"
                  className="min-h-11"
                  disabled={attaching}
                  onClick={() => void attachFromTray(row.id)}
                >
                  Attach {receiptDescription(row) || 'receipt'}
                  {row.total !== null &&
                    row.currency &&
                    ` · ${formatCurrency(row.total, row.currency)}`}
                  {` · added ${formatAdded(row.created_at)}`}
                </Button>
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  )

  return (
    <section className="space-y-2 rounded-md border border-border-dim bg-bg-card/60 p-3">
      <h3
        ref={heading}
        tabIndex={-1}
        className="text-xs font-medium text-text-secondary outline-none"
      >
        {items.length === 1 ? 'Receipt' : 'Receipts'}
      </h3>
      {items.map(({ id, row, file }) => (
        <div key={id} className="space-y-1">
          <ReceiptViewer
            id={id}
            waiting={file}
            alt={`Receipt from ${row?.vendor ?? 'this purchase'}`}
            amount={row?.total ?? amount}
          />
          <div className="flex items-center gap-1">
            <p className="mr-auto min-w-0 text-xs text-text-secondary [overflow-wrap:anywhere]">
              {row ? receiptSummary(row) : (file.problem ?? 'Waiting to upload')}
            </p>
            {row?.scan_status === 'none' && (
              <p className="shrink-0 text-xs text-text-muted">Not scanned</p>
            )}
            {row?.scan_status === 'none' && canScan && (
              <Button
                type="button"
                variant="ghost"
                className="min-h-11 px-2 text-xs"
                disabled={scanning.includes(id)}
                onClick={() => void scanAndReport(id)}
              >
                {scanning.includes(id) ? 'Scanning…' : 'Scan'}
              </Button>
            )}
            <Button
              type="button"
              variant="ghost"
              aria-label="Remove receipt"
              className="-mr-2 min-h-11 px-2 text-xs"
              disabled={removing.includes(id)}
              onClick={() => void remove(id)}
            >
              Remove
            </Button>
          </div>
          {row?.total != null && row.currency === currency && row.total !== amount && (
            <p className="text-xs text-neon-amber">
              This receipt’s total is {formatCurrency(row.total, currency)}. The expense stays as it
              is.
            </p>
          )}
        </div>
      ))}
      {items.length === 0 ? (
        addControls
      ) : (
        <details className="border-t border-border-dim">
          <summary className="flex min-h-11 cursor-pointer items-center text-xs text-text-secondary transition-colors hover:text-neon-cyan">
            + Add another
          </summary>
          {addControls}
        </details>
      )}
      {problem && (
        <p role="alert" className="text-xs text-neon-amber">
          {problem}
        </p>
      )}
    </section>
  )
}
