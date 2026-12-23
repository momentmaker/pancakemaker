import { useEffect, useState, type ReactNode } from 'react'
import { useDatabase } from '../db/DatabaseContext'
import { getExpensesOf } from '../db/receipt-matches'
import { useAppState } from '../hooks/useAppState'
import { useExpenseEditor } from '../hooks/useExpenseEditor'
import { formatAmount, formatDate } from '../lib/ai-values'
import type { ThroughFile } from '../lib/receipt-queue'
import { useSync } from '../sync/SyncContext'
import { ExpenseName } from './ExpectedReceiptRow'

const DETAIL = 'text-xs text-text-secondary'

/** The expense of each file, once this device has synced the receipt. */
function useExpensesOf(files: ThroughFile[]): ReadonlyMap<string, string> {
  const db = useDatabase()
  const { userId } = useAppState()
  const { tableVersions } = useSync()
  const { receipts = 0, expenses = 0 } = tableVersions
  const [found, setFound] = useState<ReadonlyMap<string, string>>(new Map())

  useEffect(() => {
    let active = true
    // A receipt keeps the ID under which it was expected.
    const ids = files.flatMap(({ destination }) => (destination === 'tray' ? [] : destination.id))
    getExpensesOf(db, userId, ids)
      .then((next) => {
        if (active) setFound(next)
      })
      .catch((error: unknown) => console.error('Couldn’t find the expenses', error))
    return () => {
      active = false
    }
  }, [db, userId, files, receipts, expenses])

  return found
}

interface AddedFileProps {
  file: ThroughFile
  /** Null while this device doesn’t have the expense. */
  onOpen: (() => void) | null
}

function AddedFile({ file, onOpen }: AddedFileProps): ReactNode {
  const { fileName, destination, place } = file
  const expense = destination !== 'tray' && place === 'expense' ? destination.expense : null
  const name = expense ? <ExpenseName expense={expense} /> : 'Receipts to review'
  return (
    <li className="py-2 [overflow-wrap:anywhere]">
      <div className="flex min-h-11 items-center justify-between gap-3 text-sm text-text-primary">
        {expense && onOpen ? (
          <button
            type="button"
            onClick={onOpen}
            className="min-h-11 min-w-0 text-left text-neon-cyan hover:underline"
          >
            {name}
          </button>
        ) : (
          <p className="min-w-0">{name}</p>
        )}
        {expense && <span className="shrink-0 font-mono">{formatAmount(expense)}</span>}
      </div>
      <p className={DETAIL}>
        {expense && `${formatDate(expense.date)} · `}File <bdi>{fileName}</bdi>
      </p>
      {destination !== 'tray' && place === 'tray' && (
        <p className={`mt-1 ${DETAIL}`}>Its expense was deleted.</p>
      )}
    </li>
  )
}

export function AddedFiles({ files }: { files: ThroughFile[] }): ReactNode {
  const openEditor = useExpenseEditor()
  const expenses = useExpensesOf(files)
  if (files.length === 0) return null

  function openerOf({ destination }: ThroughFile): (() => void) | null {
    const id = destination === 'tray' ? undefined : expenses.get(destination.id)
    return openEditor && id ? () => openEditor(id) : null
  }

  return (
    <section className="mt-6">
      <h2 className="text-sm font-semibold text-text-primary">
        Added on this visit ({files.length})
      </h2>
      <ul
        aria-label="Added on this visit"
        className="mt-2 divide-y divide-border-dim border-y border-border-dim"
      >
        {files.map((file) => (
          <AddedFile key={file.key} file={file} onOpen={openerOf(file)} />
        ))}
      </ul>
    </section>
  )
}
