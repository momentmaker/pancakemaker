import type { ReactNode } from 'react'
import { Link, useParams } from 'react-router-dom'
import { formatAdded } from '@pancakemaker/ledger/format'
import { AddedFiles } from '../components/AddedFiles'
import { FailedFiles, UnpairedFiles } from '../components/ChosenFiles'
import { ExpectedReceiptRow } from '../components/ExpectedReceiptRow'
import { LoadButton } from '../components/LoadButton'
import { ReceiptDropArea } from '../components/ReceiptDropArea'
import { ReceiptQueueStatus } from '../components/ReceiptQueueStatus'
import { useAskAi } from '../hooks/useAskAi'
import { useExpectedReceipts } from '../hooks/useExpectedReceipts'
import { useKeepFocus } from '../hooks/useKeepFocus'
import { usePdfUrls } from '../hooks/usePdfUrls'
import { useReceiptQueue, type ReceiptQueue, type SendFile } from '../hooks/useReceiptQueue'
import { useReceipts } from '../hooks/useReceipts'
import { useSignedInEmail } from '../hooks/useSignedInEmail'
import { findLookalikes, needsReading } from '../lib/expected-receipts'
import { whatWasUndone, type AiBatch, type ExpectedReceipt } from '../sync/ai-api'
import { isSignedInAs } from '../sync/api-client'
import { sendExpectedFile, type SendOutcome } from '../sync/send-expected-file'
import { useSync } from '../sync/SyncContext'

const TEXT = 'mt-6 text-sm text-text-secondary'
const LINK = 'text-neon-cyan hover:underline'

/** Outcomes after which the list on screen isn’t right any more. */
const LIST_CHANGED = new Set<SendOutcome['kind']>([
  'not_expected',
  'already_received',
  'history_too_long',
])

function ActivityLink(): ReactNode {
  return (
    <Link to="/settings/ai-activity" className={`inline-flex min-h-11 items-center ${LINK}`}>
      See AI activity
    </Link>
  )
}

function NothingHere({ email }: { email: string }): ReactNode {
  return (
    <div className={`${TEXT} space-y-2 [overflow-wrap:anywhere]`}>
      <p className="text-text-primary">
        Nothing is waiting here for <bdi>{email}</bdi>.
      </p>
      <p>Check that your AI is connected to this account. A list like this is kept for 30 days.</p>
      <ActivityLink />
    </div>
  )
}

function HistoryTooLong(): ReactNode {
  return (
    <div className={`${TEXT} space-y-2`}>
      <p className="text-text-primary">
        Files can’t be added here, because this account has more history than an AI connection can
        read.
      </p>
      <p>You can add each receipt to its expense yourself.</p>
      <ActivityLink />
    </div>
  )
}

function NoLongerWaiting({ batch }: { batch: AiBatch }): ReactNode {
  const { undone_at: undoneAt, not_undone: kept } = batch
  const undone = whatWasUndone(batch)
  return (
    <div className={`${TEXT} space-y-2`}>
      <p className="text-text-primary">
        {undoneAt === null
          ? 'Nothing is waiting any more.'
          : undone === 'none'
            ? `Pancakemaker stopped waiting for these receipts ${formatAdded(undoneAt)}.`
            : `This batch was undone ${formatAdded(undoneAt)}, so its receipts aren’t needed any more.`}
      </p>
      {undone === 'some' && (
        <p>
          {kept} of its changes {kept === 1 ? 'was' : 'were'} kept. AI activity shows which.
        </p>
      )}
      <ActivityLink />
    </div>
  )
}

function fileStateOf(queue: ReceiptQueue, id: string): string | null {
  const item = queue.files.find(
    ({ destination }) => destination !== null && destination !== 'tray' && destination.id === id,
  )
  if (item?.state === 'sending') return 'Adding its file…'
  return item?.state === 'waiting' ? 'Its file is next in line' : null
}

interface WaitingListProps {
  waiting: ExpectedReceipt[]
  lookalikes: Set<string>
  queue: ReceiptQueue
}

function WaitingList({ waiting, lookalikes, queue }: WaitingListProps): ReactNode {
  return (
    <section className="mt-6">
      <h2 className="text-sm font-semibold text-text-primary">
        Waiting for a file ({waiting.length})
      </h2>
      <ul
        aria-label="Waiting for a file"
        className="mt-2 divide-y divide-border-dim border-y border-border-dim"
      >
        {waiting.map((receipt) => (
          <ExpectedReceiptRow
            key={receipt.id}
            receipt={receipt}
            withReading={needsReading(receipt, lookalikes)}
            fileState={fileStateOf(queue, receipt.id)}
          />
        ))}
      </ul>
    </section>
  )
}

interface SignedInExpectedReceiptsProps {
  batchId: string
  email: string
  onAccountChanged: () => void
}

function SignedInExpectedReceipts({
  batchId,
  email,
  onAccountChanged,
}: SignedInExpectedReceiptsProps): ReactNode {
  const { forceSync } = useSync()
  const { ask, isOff } = useAskAi(email, onAccountChanged)
  const { loaded, problem, load, whyClosed } = useExpectedReceipts(batchId, ask)
  const storeFile = useReceipts()?.storeFile
  const queue = useReceiptQueue(sendFile, () => void forceSync())
  const pdfUrls = usePdfUrls(queue.files)
  useKeepFocus()

  async function leaveInTray(file: File): Promise<SendOutcome> {
    if (!storeFile) return { kind: 'stopped' }
    if (!isSignedInAs(email)) {
      onAccountChanged()
      return { kind: 'stopped' }
    }
    const stored = await storeFile(file, null)
    if ('id' in stored) return { kind: 'added', place: 'tray' }
    return { kind: 'failed', problem: stored.problem.replace(/\.?$/, '.') }
  }

  async function sendFile(...[file, destination]: Parameters<SendFile>): Promise<SendOutcome> {
    if (destination === 'tray') return leaveInTray(file)
    const closed = whyClosed()
    if (closed) return { kind: closed }
    const outcome = await sendExpectedFile(ask, destination.id, file)
    if (LIST_CHANGED.has(outcome.kind)) await load()
    return outcome
  }

  if (isOff) return <p className={TEXT}>This page isn’t available on this server.</p>
  if (!loaded) {
    return problem ? (
      <LoadButton problem={`Couldn’t load what is waiting. ${problem}`} onLoad={load}>
        Try again
      </LoadButton>
    ) : (
      <p role="status" className={TEXT}>
        Loading what is waiting…
      </p>
    )
  }

  const batch = typeof loaded === 'string' ? null : loaded.batch
  const listed = typeof loaded === 'string' ? [] : loaded.waiting
  const waiting = listed.filter(({ id }) => !queue.finished.has(id))
  const lookalikes = findLookalikes(listed)
  const undone = batch ? whatWasUndone(batch) : 'none'
  // An undo doesn’t touch what the person left for review.
  const stillAdded =
    undone === 'none'
      ? queue.through
      : queue.through.filter(({ destination }) => destination === 'tray')
  const choices = waiting
    .filter(({ id }) => !queue.taken.has(id))
    .map((receipt) => ({ receipt, withReading: needsReading(receipt, lookalikes) }))

  return (
    <>
      {batch && (
        <p className="mt-1 text-sm text-text-secondary [overflow-wrap:anywhere]">
          <bdi>{batch.app}</bdi>: <bdi>{batch.summary}</bdi>
        </p>
      )}
      {problem && (
        <LoadButton problem={`This list may be out of date. ${problem}`} onLoad={load}>
          Try again
        </LoadButton>
      )}
      {waiting.length > 0 && (
        <p className="mt-3 text-sm text-text-secondary">
          Choose all the files at once. Each goes to its expense by file name.
        </p>
      )}
      {(waiting.length > 0 || queue.files.length > 0) && (
        <ReceiptDropArea
          isHidden={waiting.length === 0}
          onFiles={(files) => queue.add(files, waiting)}
        />
      )}
      {loaded === 'none' && <NothingHere email={email} />}
      {loaded === 'history_too_long' && <HistoryTooLong />}
      {batch && waiting.length === 0 && <NoLongerWaiting batch={batch} />}
      <ReceiptQueueStatus queue={queue} undone={undone} />
      <UnpairedFiles
        files={queue.files.filter(({ state }) => state === 'unpaired')}
        pdfUrls={pdfUrls}
        choices={choices}
        canLeave={storeFile !== undefined}
        onChoose={queue.choose}
        onLeave={queue.leave}
        onTakeOff={queue.takeOff}
      />
      <FailedFiles
        files={queue.files.filter(({ state }) => state === 'failed')}
        onRetry={queue.retry}
        onTakeOff={queue.takeOff}
      />
      <AddedFiles files={stillAdded} />
      {waiting.length > 0 && (
        <WaitingList waiting={waiting} lookalikes={lookalikes} queue={queue} />
      )}
    </>
  )
}

export function ExpectedReceipts(): ReactNode {
  const { batch = '' } = useParams<{ batch: string }>()
  const { email, checkAgain } = useSignedInEmail()

  return (
    <div>
      <Link
        to="/settings/ai-activity"
        className="inline-flex min-h-8 items-center text-sm text-text-secondary hover:text-neon-cyan"
      >
        ← AI activity
      </Link>
      <h1 className="mt-3 font-mono text-2xl font-bold text-neon-cyan">
        Add the receipts your AI read
      </h1>
      {email ? (
        <SignedInExpectedReceipts
          key={`${email} ${batch}`}
          batchId={batch}
          email={email}
          onAccountChanged={checkAgain}
        />
      ) : (
        <p className={TEXT}>
          Sign in to the account your AI is connected to, then open the link again.{' '}
          <Link to="/auth/login" className={LINK}>
            Sign in
          </Link>
        </p>
      )}
    </div>
  )
}
