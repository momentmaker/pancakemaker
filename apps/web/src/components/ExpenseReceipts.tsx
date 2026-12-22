import { useEffect, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { useDatabase } from '../db/DatabaseContext'
import { getExpenseReceipts, type ReceiptRow } from '../db/receipts'
import { useReceipts } from '../hooks/useReceipts'
import { formatCurrency } from '../lib/format'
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
  const { tableVersions } = useSync()
  const version = tableVersions['receipts'] ?? 0
  const [rows, setRows] = useState<ReceiptRow[]>([])
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const [removing, setRemoving] = useState<string[]>([])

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

  if (!receipts) return null
  // A file can outlast its new row if the app closed mid-upload.
  const waiting = receipts.waiting.filter(
    (file) => file.expenseKey === expenseKey && !rows.some((row) => row.id === file.id),
  )

  async function add(files: File[]): Promise<void> {
    setBusy(true)
    setProblem('')
    for (const file of files) {
      const stored = await receipts!.storeFile(file, expenseKey)
      if ('problem' in stored) setProblem(stored.problem)
    }
    setBusy(false)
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

  const items = [
    ...rows.map((row) => ({ id: row.id, row, file: undefined })),
    ...waiting.map((file) => ({ id: file.id, row: undefined, file })),
  ]

  return (
    <section className="space-y-2 rounded-md border border-border-dim bg-bg-card/60 p-3">
      <h3 className="text-xs font-medium text-text-secondary">Receipts</h3>
      {items.map(({ id, row, file }) => (
        <div key={id} className="space-y-1">
          <ReceiptViewer
            id={id}
            waiting={file}
            alt={`Receipt from ${row?.vendor ?? 'this purchase'}`}
          />
          {file && <p className="text-xs text-text-muted">{file.problem ?? 'Waiting to upload'}</p>}
          {row?.total != null && row.currency === currency && row.total !== amount && (
            <p className="text-xs text-neon-amber">
              This receipt’s total is {formatCurrency(row.total, currency)}. The expense stays as it
              is.
            </p>
          )}
          <Button
            type="button"
            variant="ghost"
            className="min-h-11 text-red-400"
            disabled={removing.includes(id)}
            onClick={() => void remove(id)}
          >
            Remove receipt
          </Button>
        </div>
      ))}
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
      {problem && (
        <p role="alert" className="text-xs text-neon-amber">
          {problem}
        </p>
      )}
    </section>
  )
}
