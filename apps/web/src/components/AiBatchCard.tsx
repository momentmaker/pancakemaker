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

const waitingIn = (batch: AiBatch): number => batch.waiting_receipts ?? 0

const onlyWaits = (batch: AiBatch): boolean => batch.not_undone === 0 && waitingIn(batch) > 0

// The first undo sets the time, also when it kept every change and only ended the waiting.
const onlyStoppedWaiting = (batch: AiBatch): boolean =>
  batch.undone_at !== null && batch.not_undone === batch.changes

interface UndoWords {
  title: string
  action: string
  busy: string
  failed: string
  unsure: string
  gone: string
  maybeDone: string
  checkFailed: string
}

const UNDO: UndoWords = {
  title: 'Undo changes',
  action: 'Undo',
  busy: 'Undoing…',
  failed: 'Couldn’t undo.',
  unsure: 'The server didn’t confirm the undo.',
  gone: 'The server no longer has this batch, so it can’t be undone. You can still change its expenses yourself.',
  maybeDone: 'This batch may have been undone.',
  checkFailed: 'Couldn’t load this batch again. Check it again before you undo anything.',
}

const STOP_WAITING: UndoWords = {
  title: 'Stop waiting',
  action: 'Stop waiting',
  busy: 'Stopping…',
  failed: 'Couldn’t stop waiting.',
  unsure: 'The server didn’t confirm that it stopped waiting.',
  gone: 'The server no longer has this batch, so there’s nothing left to stop.',
  maybeDone: 'This batch may have stopped waiting.',
  checkFailed: 'Couldn’t load this batch again. Check it again before you try again.',
}

// Undoing a batch that only waits for files changes no expense.
const wordsFor = (batch: AiBatch): UndoWords => (onlyWaits(batch) ? STOP_WAITING : UNDO)

/** A batch with the number of the request that brought it. */
export interface LoadedBatch extends AiBatch {
  request: number
}

function UndoQuestion({ batch }: { batch: AiBatch }): ReactNode {
  const waiting = waitingIn(batch)
  if (onlyWaits(batch)) return `Stop waiting for ${countReceipts(waiting)}?`
  const count = countChanges(batch.not_undone)
  return (
    <>
      {batch.undone_at ? `Undo the ${count}` : `Undo ${count}`} by <bdi>{batch.app}</bdi>
      {batch.undone_at && ` that ${wasOrWere(batch.not_undone)} kept`}
      {waiting > 0 && ` and stop waiting for ${countReceipts(waiting)}`}?
    </>
  )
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
  const words = wordsFor(batch)
  return (
    <Modal open onClose={onClose} title={words.title} busy={busy}>
      <div className="space-y-3 text-sm text-text-secondary [overflow-wrap:anywhere]">
        <p className="text-text-primary">
          <UndoQuestion batch={batch} />
        </p>
        <p>
          <bdi>{batch.summary}</bdi>
        </p>
        {onlyWaits(batch) ? (
          <p>
            <bdi>{batch.app}</bdi> asked for {waitingIn(batch) === 1 ? 'it' : 'them'}. Your expenses
            stay as they are.
          </p>
        ) : (
          <>
            <p>What was changed or deleted since then is kept. You’ll see a list of it.</p>
            {hasNewerToUndo && (
              <p>Newer batches are best undone first, because changes they made are kept.</p>
            )}
          </>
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
          {busy ? words.busy : words.action}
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

function describeResult({ undone, kept, stopped_waiting: stopped = 0 }: AiUndoResult): string {
  const done = [
    undone > 0 && `${countChanges(undone)} undone.`,
    stopped > 0 && `No longer waiting for ${countReceipts(stopped)}.`,
  ].filter(Boolean)
  const lead = done.join(' ') || 'Nothing was undone.'
  return kept.length > 0 ? `${lead} This was kept:` : lead
}

function describeAnswer(answer: Answer, words: UndoWords): string {
  if (answer.kind === 'undone') return describeResult(answer.result)
  if (answer.kind === 'refused') return `${words.failed} ${answer.reason.replace(/\.$/, '')}.`
  return words[answer.kind]
}

type Found = 'undone' | 'stopped' | 'not_undone' | 'still_waiting' | 'nothing_waits'

const FOUND: Record<Found, string> = {
  undone: 'it was undone.',
  stopped: 'it stopped waiting.',
  not_undone: 'it isn’t undone. You can try again.',
  still_waiting: 'it’s still waiting. You can try again.',
  nothing_waits: 'it isn’t waiting for receipts any more.',
}

// Fewer waiting files alone are no sign of an undo, because files also arrive.
function findOut(before: AiBatch, now: AiBatch): Found {
  const isFirstUndo = now.undone_at !== before.undone_at
  if (isFirstUndo && onlyStoppedWaiting(now)) return 'stopped'
  if (isFirstUndo || now.not_undone < before.not_undone) return 'undone'
  if (!onlyWaits(before)) return 'not_undone'
  return waitingIn(now) > 0 ? 'still_waiting' : 'nothing_waits'
}

const LEAD_COLORS: Record<Answer['kind'], string> = {
  undone: 'text-text-primary',
  refused: 'text-red-400',
  gone: 'text-red-400',
  unsure: 'text-neon-amber',
}

function KeptName({ type, name }: AiKeptRecord): ReactNode {
  if (type === 'expense') return <bdi>{name}</bdi>
  const hasName = type === 'category' || name !== 'receipt'
  return (
    <>
      <span className="text-text-secondary">{type === 'receipt' ? 'Receipt' : 'Category'}</span>
      {hasName && (
        <>
          {' '}
          <bdi>{name}</bdi>
        </>
      )}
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
  const [sent, setSent] = useState<AiBatch | null>(null)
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

  const isSending = sent !== null
  const isOutOfDate = outcome !== null && batch.request <= outcome.lastRequest
  const found = outcome?.kind === 'unsure' && !isOutOfDate ? findOut(outcome.sentFor, batch) : null

  const syncAfterUndo = useCallback(async (): Promise<void> => {
    setSyncStep('syncing')
    await forceSync()
    setSyncStep('waiting')
  }, [forceSync])

  const foundUndone = found === 'undone'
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
      const lead = onlyWaits(batch) ? STOP_WAITING.failed : 'Your undo didn’t go through.'
      setProblem(`${lead} ${whatToDo(result)}`)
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
    setSent(batch)
    setProblem(null)
    await sendUndo()
    sending.current = false
    setSent(null)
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
  const waiting = isOutOfDate ? 0 : waitingIn(batch)
  const hasStoppedWaiting = onlyStoppedWaiting(batch)
  const hasRunOut = !batch.undone_at && batch.changes === 0 && waitingIn(batch) === 0
  const isTooOld = !batch.can_undo && (batch.not_undone > 0 || waitingIn(batch) > 0)
  const words = outcome ? wordsFor(outcome.sentFor) : UNDO
  const news = [
    isOutOfDate && outcome.kind === 'unsure' && words.maybeDone,
    isChecking && outcome?.kind === 'unsure' && 'Checking…',
    found && `Checked again: ${FOUND[found]}`,
    isOutOfDate && checkFailed && words.checkFailed,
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
            {batch.undone_at && !hasStoppedWaiting ? 'Undo the rest' : wordsFor(batch).action}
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
          {`${hasStoppedWaiting ? 'Stopped waiting' : 'Undone'} ${formatAdded(batch.undone_at)}`}
          {batch.not_undone > 0 &&
            ` · ${countChanges(batch.not_undone)} ${wasOrWere(batch.not_undone)} kept`}
        </p>
      )}
      {hasRunOut && <p className={NOTE}>No longer waiting for receipts.</p>}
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
            {describeAnswer(outcome, words)}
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
      {batch.changes > 0 && (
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
          batch={sent ?? batch}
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
