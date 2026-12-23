import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import type { ReceiptQueue } from '../hooks/useReceiptQueue'
import { Button } from './Button'

const LINK = 'inline-flex min-h-11 items-center text-sm text-neon-cyan hover:underline'

const countFiles = (count: number): string => (count === 1 ? '1 file' : `${count} files`)

function resultLines({ files, leftOut }: ReceiptQueue, added: number, inTray: number): string[] {
  const failed = files.filter(({ state }) => state === 'failed').length
  const unpaired = files.filter(({ state }) => state === 'unpaired').length
  return [
    added === 1 && '1 receipt was added to its expense.',
    added > 1 && `${added} receipts were added to their expenses.`,
    inTray > 0 && `${countFiles(inTray)} ${inTray === 1 ? 'is' : 'are'} in Receipts to review.`,
    failed > 0 && `${countFiles(failed)} ${failed === 1 ? 'wasn’t' : 'weren’t'} added.`,
    unpaired > 0 && `${countFiles(unpaired)} ${unpaired === 1 ? 'has' : 'have'} no expense yet.`,
    leftOut > 0 &&
      `${countFiles(leftOut)} ${leftOut === 1 ? 'was' : 'were'} left out, because you chose ${leftOut === 1 ? 'it' : 'them'} before.`,
  ].filter((line) => line !== false)
}

interface ReceiptQueueStatusProps {
  queue: ReceiptQueue
  /** An undo removes what was added with the batch, but not what the person left for review. */
  isUndone: boolean
}

export function ReceiptQueueStatus({ queue, isUndone }: ReceiptQueueStatusProps): ReactNode {
  const { progress, heldBy, files, resume } = queue
  const added = isUndone ? 0 : queue.added
  const inTray = queue.leftInTray + (isUndone ? 0 : queue.sentToTray)
  const waiting = files.filter(({ state }) => state === 'waiting').length
  return (
    <>
      <div role="status" className="mt-4 space-y-1 text-sm text-text-primary">
        {progress ? (
          <p>
            Adding {progress.current} of {progress.total}…
          </p>
        ) : (
          resultLines(queue, added, inTray).map((line) => <p key={line}>{line}</p>)
        )}
      </div>
      {!progress && inTray > 0 && (
        <Link to="/receipts" className={LINK}>
          Open Receipts to review
        </Link>
      )}
      {heldBy && waiting > 0 && !progress && (
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <p role="alert" className="text-sm text-red-400 [overflow-wrap:anywhere]">
            {heldBy} {countFiles(waiting)} {waiting === 1 ? 'is' : 'are'} still waiting here.
          </p>
          <Button variant="secondary" className="min-h-11" onClick={resume}>
            Try again
          </Button>
        </div>
      )}
    </>
  )
}
