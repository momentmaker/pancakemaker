import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import type { ReceiptQueue } from '../hooks/useReceiptQueue'
import { Button } from './Button'

const LINK = 'inline-flex min-h-11 items-center text-sm text-neon-cyan hover:underline'

const countFiles = (count: number): string => (count === 1 ? '1 file' : `${count} files`)

const countInTray = (
  { leftInTray, sentToTray }: ReceiptQueue,
  undone: ReceiptQueueStatusProps['undone'],
): number => leftInTray + (undone === 'none' ? sentToTray : 0)

function addedLines(queue: ReceiptQueue, undone: ReceiptQueueStatusProps['undone']): string[] {
  const { added, sentToTray } = queue
  const beforeUndo = undone === 'some' ? added + sentToTray : 0
  const inTray = countInTray(queue, undone)
  return [
    undone === 'none' && added === 1 && '1 receipt was added to its expense.',
    undone === 'none' && added > 1 && `${added} receipts were added to their expenses.`,
    beforeUndo === 1 && '1 receipt was added before the undo.',
    beforeUndo > 1 && `${beforeUndo} receipts were added before the undo.`,
    inTray > 0 && `${countFiles(inTray)} ${inTray === 1 ? 'is' : 'are'} in Receipts to review.`,
  ].filter((line) => line !== false)
}

function openLines({ files, leftOut }: ReceiptQueue): string[] {
  const failed = files.filter(({ state }) => state === 'failed').length
  const unpaired = files.filter(({ state }) => state === 'unpaired').length
  return [
    failed > 0 && `${countFiles(failed)} ${failed === 1 ? 'wasn’t' : 'weren’t'} added.`,
    unpaired > 0 && `${countFiles(unpaired)} ${unpaired === 1 ? 'has' : 'have'} no expense yet.`,
    leftOut > 0 &&
      `${countFiles(leftOut)} ${leftOut === 1 ? 'was' : 'were'} left out, because you chose ${leftOut === 1 ? 'it' : 'them'} before.`,
  ].filter((line) => line !== false)
}

interface ReceiptQueueStatusProps {
  queue: ReceiptQueue
  /** An undo doesn’t touch what the person left for review. */
  undone: 'none' | 'some' | 'all'
}

export function ReceiptQueueStatus({ queue, undone }: ReceiptQueueStatusProps): ReactNode {
  const { progress, heldBy, files, resume } = queue
  const waiting = files.filter(({ state }) => state === 'waiting').length
  return (
    <>
      <div role="status" className="mt-4 space-y-1 text-sm text-text-primary">
        {progress ? (
          <p>
            Adding {progress.current} of {progress.total}…
          </p>
        ) : (
          [...addedLines(queue, undone), ...openLines(queue)].map((line) => (
            <p key={line}>{line}</p>
          ))
        )}
      </div>
      {!progress && countInTray(queue, undone) > 0 && (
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
