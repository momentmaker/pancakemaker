import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { Link } from 'react-router-dom'
import { formatAdded } from '@pancakemaker/ledger/format'
import {
  undoAiBatch,
  whatToDo,
  type AiBatch,
  type AiChangePage,
  type AiKeptRecord,
  type AiUndoResult,
  type AskAi,
} from '../sync/ai-api'
import type { ApiResult } from '../sync/api-client'
import { useSync } from '../sync/SyncContext'
import { AiBatchChanges } from './AiBatchChanges'
import { Button } from './Button'
import { Card } from './Card'
import { Modal } from './Modal'

const TOUCH_TARGET = 'min-h-11 shrink-0'
const NOTE = 'mt-1 text-xs text-text-secondary'

const wasOrWere = (count: number): string => (count === 1 ? 'was' : 'were')

const countChanges = (count: number): string => (count === 1 ? '1 change' : `${count} changes`)

const countReceipts = (count: number): string => (count === 1 ? '1 receipt' : `${count} receipts`)

/** A batch with the number of the request that brought it. */
export interface LoadedBatch extends AiBatch {
  request: number
}

interface UndoDialogProps {
  batch: AiBatch
  hasNewerToUndo: boolean
  busy: boolean
  problem: string | null
  onClose: () => void
  onUndo: () => void
}

function UndoDialog({
  batch,
  hasNewerToUndo,
  busy,
  problem,
  onClose,
  onUndo,
}: UndoDialogProps): ReactNode {
  const count = countChanges(batch.not_undone)
  return (
    <Modal open onClose={onClose} title="Undo changes" busy={busy}>
      <div className="space-y-3 text-sm text-text-secondary [overflow-wrap:anywhere]">
        <p className="text-text-primary">
          {batch.undone_at ? `Undo the ${count}` : `Undo ${count}`} by <bdi>{batch.app}</bdi>
          {batch.undone_at && ` that ${wasOrWere(batch.not_undone)} kept`}?
        </p>
        <p>
          <bdi>{batch.summary}</bdi>
        </p>
        <p>What was changed or deleted since then is kept. You’ll see a list of it.</p>
        {hasNewerToUndo && (
          <p>Newer batches are best undone first, because changes they made are kept.</p>
        )}
      </div>
      {problem && (
        <p role="alert" className="mt-3 text-sm text-red-400">
          {problem}
        </p>
      )}
      <div className="mt-4 flex justify-end gap-2">
        <Button variant="ghost" className={TOUCH_TARGET} disabled={busy} onClick={onClose}>
          Cancel
        </Button>
        <Button variant="danger" className={TOUCH_TARGET} disabled={busy} onClick={onUndo}>
          {busy ? 'Undoing…' : 'Undo'}
        </Button>
      </div>
    </Modal>
  )
}

type Answer =
  | { kind: 'undone'; result: AiUndoResult }
  | { kind: 'refused'; reason: string }
  | { kind: 'gone' }
  | { kind: 'unsure' }

// What was asked for up to the answer may not show the undo yet. Only a later request can.
type Outcome = Answer & { sentFor: AiBatch; lastRequest: number }

function describeAnswer(answer: Answer): string {
  if (answer.kind === 'unsure') {
    return 'The server didn’t confirm the undo.'
  }
  if (answer.kind === 'gone') {
    return 'The server no longer has this batch, so it can’t be undone. You can still change its expenses yourself.'
  }
  if (answer.kind === 'refused') return `Couldn’t undo. ${answer.reason.replace(/\.$/, '')}.`
  const { undone, kept } = answer.result
  const lead = undone === 0 ? 'Nothing was undone.' : `${countChanges(undone)} undone.`
  return kept.length > 0 ? `${lead} This was kept:` : lead
}

const wasUndoneSince = (before: AiBatch, now: AiBatch): boolean =>
  now.undone_at !== before.undone_at || now.not_undone < before.not_undone

const LEAD_COLORS: Record<Answer['kind'], string> = {
  undone: 'text-text-primary',
  refused: 'text-red-400',
  gone: 'text-red-400',
  unsure: 'text-neon-amber',
}

function KeptName({ type, name }: AiKeptRecord): ReactNode {
  if (type === 'expense') return <bdi>{name}</bdi>
  if (type === 'receipt' && name === 'receipt') return 'Receipt'
  return (
    <>
      <span className="text-text-secondary">{type === 'receipt' ? 'Receipt' : 'Category'} </span>
      <bdi>{name}</bdi>
    </>
  )
}

function UndoResultDetails({ result }: { result: AiUndoResult }): ReactNode {
  const { kept, receipts_erased: erased, later_charges: laterCharges } = result
  return (
    <>
      {kept.length > 0 && (
        <ul aria-label="Kept" className="mt-2 space-y-2">
          {kept.map((record) => (
            <li key={`${record.type}-${record.id}`} className="text-sm text-text-primary">
              <KeptName {...record} />
              <span className="block text-xs text-text-secondary">{record.reason}</span>
            </li>
          ))}
        </ul>
      )}
      {erased > 0 && (
        <p className="mt-2 text-xs text-text-secondary">
          {countReceipts(erased)} couldn’t be restored. A removed receipt is erased after 30 days.
        </p>
      )}
      {laterCharges > 0 && (
        <p className="mt-2 text-xs text-text-secondary">
          {laterCharges === 1
            ? '1 later recurring charge still has'
            : `${laterCharges} later recurring charges still have`}{' '}
          values from before this undo. New charges copy the newest one, so check it.
        </p>
      )}
    </>
  )
}

interface WaitingReceiptsProps {
  batchId: string
  count: number
  summaryId: string
}

function WaitingReceipts({ batchId, count, summaryId }: WaitingReceiptsProps): ReactNode {
  return (
    <div className="mt-2 flex flex-wrap items-center gap-x-3 text-sm text-text-primary">
      <span>Waiting for {countReceipts(count)}</span>
      <Link
        to={`/receipts/from-ai/${encodeURIComponent(batchId)}`}
        aria-describedby={summaryId}
        className="inline-flex min-h-11 items-center text-neon-cyan hover:underline"
      >
        {count === 1 ? 'Add receipt' : 'Add receipts'}
      </Link>
    </div>
  )
}

type SyncStep = 'none' | 'syncing' | 'waiting' | 'synced'

const SYNC_NOTES: Record<SyncStep, string | null> = {
  none: null,
  syncing: 'The undo is saved. Syncing this device…',
  waiting: 'The undo is saved. It reaches this device when it syncs.',
  synced: 'This device is up to date.',
}

interface AiBatchCardProps {
  batch: LoadedBatch
  hasNewerToUndo: boolean
  ask: AskAi
  /** Returns the number of the last request before the answer. */
  onUndoAnswered: () => number
  onReload: (id: string) => Promise<ApiResult<AiChangePage> | null>
}

export function AiBatchCard({
  batch,
  hasNewerToUndo,
  ask,
  onUndoAnswered,
  onReload,
}: AiBatchCardProps): ReactNode {
  const { status, forceSync } = useSync()
  const [isOpen, setIsOpen] = useState(false)
  const [isAsking, setIsAsking] = useState(false)
  const [isSending, setIsSending] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const [outcome, setOutcome] = useState<Outcome | null>(null)
  const [isChecking, setIsChecking] = useState(false)
  const [checkFailed, setCheckFailed] = useState(false)
  const [syncStep, setSyncStep] = useState<SyncStep>('none')
  const [focuses, setFocuses] = useState(0)
  const sending = useRef(false)
  const lead = useRef<HTMLParagraphElement>(null)
  const heading = useRef<HTMLHeadingElement>(null)
  const summaryId = useId()

  const isOutOfDate = outcome !== null && batch.request <= outcome.lastRequest
  const isRechecked = outcome?.kind === 'unsure' && !isOutOfDate
  const foundUndone = isRechecked && wasUndoneSince(outcome.sentFor, batch)

  const syncAfterUndo = useCallback(async (): Promise<void> => {
    setSyncStep('syncing')
    await forceSync()
    setSyncStep('waiting')
  }, [forceSync])

  useEffect(() => {
    if (foundUndone) void syncAfterUndo()
  }, [foundUndone, syncAfterUndo])

  // Kept once it's reached, because later syncs have nothing to do with this undo.
  const reachedStep = syncStep === 'waiting' && status === 'synced' ? 'synced' : syncStep
  useEffect(() => setSyncStep(reachedStep), [reachedStep])

  // The dialog and the button that had focus are gone by now.
  useLayoutEffect(() => {
    if (focuses > 0) (lead.current ?? heading.current)?.focus()
  }, [focuses])

  // Before the paint, so that the question never asks about 0 changes.
  const isQuestionOutdated = isAsking && !isSending && !batch.can_undo
  useLayoutEffect(() => {
    if (!isQuestionOutdated) return
    setIsAsking(false)
    setProblem(null)
    setFocuses((count) => count + 1)
  }, [isQuestionOutdated])

  const outcomeOf = (answer: Answer): Outcome => ({
    ...answer,
    sentFor: batch,
    lastRequest: onUndoAnswered(),
  })

  const focusLead = (): void => setFocuses((count) => count + 1)

  async function check(): Promise<void> {
    setIsChecking(true)
    setCheckFailed(false)
    const result = await onReload(batch.id)
    if (!result) return
    setIsChecking(false)
    if (result.success) return
    if (result.status === 404) setOutcome(outcomeOf({ kind: 'gone' }))
    else setCheckFailed(true)
  }

  async function checkAgain(): Promise<void> {
    await check()
    focusLead()
  }

  function showAnswer(answer: Answer): void {
    setOutcome(outcomeOf(answer))
    setSyncStep('none')
    setIsAsking(false)
    focusLead()
    if (answer.kind !== 'gone') void check()
  }

  async function sendUndo(): Promise<void> {
    const result = await ask(() => undoAiBatch(batch.id))
    if (!result) return
    if (result.success) {
      showAnswer({ kind: 'undone', result: result.data })
      if (result.data.undone > 0) void syncAfterUndo()
    } else if (result.status === 401) {
      setProblem(`Your undo didn’t go through. ${whatToDo(result)}`)
    } else if (result.status === 404) {
      showAnswer({ kind: 'gone' })
    } else if (result.status === 409) {
      showAnswer({ kind: 'refused', reason: result.error })
    } else {
      showAnswer({ kind: 'unsure' })
    }
  }

  async function undo(): Promise<void> {
    if (sending.current) return
    if (!navigator.onLine) {
      setProblem('You’re offline. Connect to the internet, then try again.')
      return
    }
    sending.current = true
    setIsSending(true)
    setProblem(null)
    await sendUndo()
    sending.current = false
    setIsSending(false)
  }

  // A browser can close the dialog during an undo. Its problem then shows on the card.
  function closeDialog(): void {
    setIsAsking(false)
    if (!isSending) setProblem(null)
  }

  function openDialog(): void {
    setProblem(null)
    setIsAsking(true)
  }

  const isGone = outcome?.kind === 'gone' && isOutOfDate
  const canCheckAgain = isOutOfDate && !isGone && !isChecking
  const canUndo = batch.can_undo && !isGone && !canCheckAgain
  const waiting = isOutOfDate ? 0 : (batch.waiting_receipts ?? 0)
  const isTooOld = !batch.can_undo && batch.not_undone > 0
  const news = [
    isOutOfDate && outcome.kind === 'unsure' && 'This batch may have been undone.',
    isChecking && outcome?.kind === 'unsure' && 'Checking…',
    isRechecked &&
      (foundUndone
        ? 'Checked again: it was undone.'
        : 'Checked again: it isn’t undone. You can try again.'),
    isOutOfDate &&
      checkFailed &&
      'Couldn’t load this batch again. Check it again before you undo anything.',
    SYNC_NOTES[reachedStep],
  ].filter(Boolean)

  return (
    <Card>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 [overflow-wrap:anywhere]">
          <h2
            ref={heading}
            id={summaryId}
            tabIndex={-1}
            className="text-sm text-text-primary focus-visible:outline-neon-cyan"
          >
            <bdi>{batch.summary}</bdi>
          </h2>
          <p className={NOTE}>
            <bdi>{batch.app}</bdi> · <span>{formatAdded(batch.created_at)}</span>
          </p>
        </div>
        {canUndo && (
          <Button
            variant="secondary"
            className={TOUCH_TARGET}
            aria-describedby={summaryId}
            disabled={isSending || isChecking}
            onClick={openDialog}
          >
            {batch.undone_at ? 'Undo the rest' : 'Undo'}
          </Button>
        )}
        {canCheckAgain && (
          <Button
            variant="secondary"
            className={TOUCH_TARGET}
            aria-describedby={summaryId}
            onClick={() => void checkAgain()}
          >
            Check again
          </Button>
        )}
      </div>
      {batch.undone_at && (
        <p className={NOTE}>
          {`Undone ${formatAdded(batch.undone_at)}`}
          {batch.not_undone > 0 &&
            ` · ${countChanges(batch.not_undone)} ${wasOrWere(batch.not_undone)} kept`}
        </p>
      )}
      {isTooOld && <p className={NOTE}>This is over 90 days old, so it can’t be undone.</p>}
      {problem && !isAsking && batch.can_undo && (
        <p role="alert" className="mt-3 text-sm text-red-400">
          {problem}
        </p>
      )}
      {outcome && (
        <div className="mt-3 rounded-md border border-border-dim bg-bg-secondary p-3 [overflow-wrap:anywhere]">
          <p
            ref={lead}
            tabIndex={-1}
            className={`text-sm focus-visible:outline-neon-cyan ${LEAD_COLORS[outcome.kind]}`}
          >
            {describeAnswer(outcome)}
          </p>
          {outcome.kind === 'undone' && <UndoResultDetails result={outcome.result} />}
          <div role="status" aria-atomic="false" className="text-xs text-text-secondary">
            {news.map((line) => (
              <p key={String(line)} className="mt-2">
                {line}
              </p>
            ))}
          </div>
        </div>
      )}
      {waiting > 0 && <WaitingReceipts batchId={batch.id} count={waiting} summaryId={summaryId} />}
      {batch.changes > 0 ? (
        <button
          type="button"
          aria-expanded={isOpen}
          aria-describedby={summaryId}
          onClick={() => setIsOpen(!isOpen)}
          className="-mb-2 mt-1 inline-flex min-h-11 items-center gap-1.5 text-sm text-neon-cyan hover:underline"
        >
          {countChanges(batch.changes)}
          <span aria-hidden="true" className="font-mono text-xs">
            {isOpen ? '−' : '+'}
          </span>
        </button>
      ) : (
        <p className={NOTE}>No changes</p>
      )}
      {isOpen && batch.changes > 0 && (
        <AiBatchChanges
          key={`${batch.changes}-${batch.not_undone}-${batch.undone_at}`}
          batchId={batch.id}
          ask={ask}
        />
      )}
      {isAsking && (
        <UndoDialog
          batch={batch}
          hasNewerToUndo={hasNewerToUndo}
          busy={isSending}
          problem={problem}
          onClose={closeDialog}
          onUndo={() => void undo()}
        />
      )}
    </Card>
  )
}
