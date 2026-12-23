import { useId, type ReactNode } from 'react'
import type { ChosenFile } from '../lib/receipt-queue'
import { Button } from './Button'
import { ExpenseName } from './ExpectedReceiptRow'

interface FailedFileProps {
  item: ChosenFile
  onRetry: () => void
}

export function FailedFile({ item, onRetry }: FailedFileProps): ReactNode {
  const nameId = useId()
  const { file, destination, problem } = item
  return (
    <li
      tabIndex={-1}
      aria-labelledby={nameId}
      className="flex items-start justify-between gap-3 py-3 [overflow-wrap:anywhere] focus-visible:outline-neon-cyan"
    >
      <div className="min-w-0">
        <p id={nameId} className="text-sm text-text-primary">
          <bdi>{file.name}</bdi>
        </p>
        <p className="mt-1 text-xs text-red-400">{problem}</p>
        <p className="mt-1 text-xs text-text-secondary">
          For{' '}
          {destination && destination !== 'tray' ? (
            <ExpenseName expense={destination.expense} />
          ) : (
            'Receipts to review'
          )}
        </p>
      </div>
      <Button
        variant="secondary"
        className="min-h-11 shrink-0"
        aria-describedby={nameId}
        onClick={onRetry}
      >
        Try again
      </Button>
    </li>
  )
}
