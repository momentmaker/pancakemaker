import { useEffect, useRef, useState, type ReactNode } from 'react'
import { AddReceiptButton } from '../components/AddReceiptButton'
import { Button } from '../components/Button'
import { Card } from '../components/Card'
import { InboxLine } from '../components/InboxHint'
import { ReceiptThumbnail } from '../components/ReceiptThumbnail'
import { useReceiptCapture } from '../hooks/useReceiptCapture'
import { useReceipts } from '../hooks/useReceipts'
import { useTurns } from '../hooks/useTurns'
import { useUnlinkedReceipts, withoutStored } from '../hooks/useUnlinkedReceipts'
import { focusHeadingIfLost } from '../lib/focus'
import { receiptSummary } from '../lib/receipt-draft'
import { formatAdded } from '@pancakemaker/ledger/format'

const SCAN_NOTES = { none: 'Not scanned', failed: 'Couldn’t read this one', done: null }

export function Receipts(): ReactNode {
  const receipts = useReceipts()
  const capture = useReceiptCapture()
  const rows = useUnlinkedReceipts()
  const inTurn = useTurns()
  const [problem, setProblem] = useState('')
  const waiting = receipts?.waiting ?? []
  const ids = [...withoutStored(waiting, rows), ...rows].map((item) => item.id).join()
  const shownIds = useRef(ids)

  useEffect(() => {
    const removed = shownIds.current.split(',').some((id) => id && !ids.includes(id))
    shownIds.current = ids
    if (removed) focusHeadingIfLost()
  }, [ids])

  if (!receipts || !capture) {
    return <p className="text-sm text-text-muted">Receipts aren’t available here.</p>
  }
  const { config, removeReceipt, retryUploads } = receipts
  const items = [
    ...withoutStored(waiting, rows).map((file) => ({
      id: file.id,
      file,
      title: file.expenseKey ? 'Receipt for an expense' : 'New receipt',
      addedAt: file.createdAt,
      note: file.problem ?? 'Waiting to upload',
      canReview: file.expenseKey === null,
    })),
    ...rows.map((row) => ({
      id: row.id,
      file: undefined,
      title: receiptSummary(row) || 'New receipt',
      addedAt: row.created_at,
      note: SCAN_NOTES[row.scan_status],
      canReview: true,
    })),
  ]

  async function attempt(action: () => Promise<void>, failure: string): Promise<void> {
    setProblem('')
    try {
      await action()
    } catch (error) {
      console.error(failure, error)
      setProblem(`${failure}. Try again.`)
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <h1 className="font-mono text-xl font-bold text-neon-cyan">Receipts to review</h1>
        <AddReceiptButton />
      </div>
      {config?.inboxAddress && <InboxLine address={config.inboxAddress} />}
      {waiting.length > 0 && (
        <Button
          variant="secondary"
          onClick={() => void attempt(retryUploads, 'Couldn’t upload your receipts')}
        >
          Upload now
        </Button>
      )}
      {problem && (
        <p role="alert" className="text-xs text-neon-amber">
          {problem}
        </p>
      )}
      {items.length === 0 && (
        <p className="text-sm text-text-muted">
          Nothing to review. Receipts you add land here until they’re with an expense.
        </p>
      )}
      <ul className="space-y-2">
        {items.map((item) => (
          <li key={item.id}>
            <Card className="flex items-center gap-4">
              {item.canReview ? (
                <button
                  type="button"
                  aria-label="Open receipt"
                  aria-describedby={`receipt-${item.id}`}
                  onClick={() => capture.openReceipt(item.id)}
                  className="shrink-0 rounded-md transition-opacity hover:opacity-80"
                >
                  <ReceiptThumbnail id={item.id} waiting={item.file} inTurn={inTurn} />
                </button>
              ) : (
                <div className="shrink-0">
                  <ReceiptThumbnail id={item.id} waiting={item.file} inTurn={inTurn} />
                </div>
              )}
              <div className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                  <p
                    id={`receipt-${item.id}`}
                    className="text-sm text-text-primary [overflow-wrap:anywhere]"
                  >
                    {item.title}
                  </p>
                  <p className="text-xs text-text-muted">Added {formatAdded(item.addedAt)}</p>
                  {item.note && <p className="text-xs text-text-muted">{item.note}</p>}
                </div>
                <div className="flex gap-2">
                  {item.canReview && (
                    <Button
                      aria-describedby={`receipt-${item.id}`}
                      onClick={() => capture.openReceipt(item.id)}
                    >
                      Review
                    </Button>
                  )}
                  <Button
                    variant="ghost"
                    className="text-red-400"
                    aria-describedby={`receipt-${item.id}`}
                    onClick={() =>
                      void attempt(() => removeReceipt(item.id), 'Couldn’t remove the receipt')
                    }
                  >
                    Remove
                  </Button>
                </div>
              </div>
            </Card>
          </li>
        ))}
      </ul>
    </div>
  )
}
