import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  addFiles,
  countThrough,
  EMPTY_QUEUE,
  giveToExpense,
  isOnItsWay,
  leaveInTray,
  markSending,
  nextToSend,
  sendAgain,
  settle,
  takenBy,
  takeOff,
  type Destination,
  type QueueState,
} from '../lib/receipt-queue.js'
import type { ExpectedReceipt } from '../sync/ai-api.js'
import type { SendOutcome } from '../sync/send-expected-file.js'

export type SendFile = (file: File, destination: Destination) => Promise<SendOutcome>

export interface ReceiptQueue
  extends
    Pick<QueueState, 'files' | 'finished' | 'through' | 'leftOut' | 'heldBy'>,
    ReturnType<typeof countThrough> {
  /** Null while nothing is on its way. */
  progress: { current: number; total: number } | null
  taken: ReadonlySet<string>
  /** Sends the files whose name fits exactly one of the waiting receipts. */
  add: (files: File[], waiting: ExpectedReceipt[]) => void
  choose: (key: number, expense: ExpectedReceipt) => void
  leave: (keys: number[]) => void
  takeOff: (key: number) => void
  retry: (keys: number[]) => void
  resume: () => void
}

function progressOf({ files, heldBy, settled }: QueueState): ReceiptQueue['progress'] {
  if (!files.some(({ state }) => state === 'sending')) return null
  const isLeft = ({ state, destination }: QueueState['files'][number]): boolean =>
    state === 'sending' || (state === 'waiting' && (heldBy === null || destination === 'tray'))
  return { current: settled + 1, total: settled + files.filter(isLeft).length }
}

// Closing the tab forgets the files that are still to be sent.
const askBeforeClosing = (event: BeforeUnloadEvent): void => event.preventDefault()

/**
 * Sends the chosen files one at a time. `onThrough` runs once when no file is left to send, if
 * any was added.
 */
export function useReceiptQueue(send: SendFile, onThrough: () => void): ReceiptQueue {
  // The run reads the newest state between two files, which a render may not have shown yet.
  const newest = useRef(EMPTY_QUEUE)
  const [state, setState] = useState(EMPTY_QUEUE)
  const isRunning = useRef(false)
  const callbacks = useRef({ send, onThrough })

  useLayoutEffect(() => {
    callbacks.current = { send, onThrough }
  }, [send, onThrough])

  const update = useCallback((change: (current: QueueState) => QueueState): void => {
    newest.current = change(newest.current)
    setState(newest.current)
  }, [])

  const trySending = useCallback<SendFile>(async (file, destination) => {
    try {
      return await callbacks.current.send(file, destination)
    } catch (error) {
      console.error('Couldn’t add the receipt', error)
      return { kind: 'failed', problem: 'Something went wrong with this file. Try again.' }
    }
  }, [])

  const run = useCallback(async (): Promise<void> => {
    if (isRunning.current) return
    isRunning.current = true
    // The run goes on after the person leaves the page, when the effect below has ended.
    const askWhileRunning = (event: BeforeUnloadEvent): void => askBeforeClosing(event)
    window.addEventListener('beforeunload', askWhileRunning)
    const before = newest.current.through.length
    for (let item = nextToSend(newest.current); item; item = nextToSend(newest.current)) {
      const sending = item
      update((current) => markSending(current, sending))
      const outcome = await trySending(sending.file, sending.destination)
      update((current) => settle(current, sending, outcome))
      if (outcome.kind === 'stopped') break
    }
    isRunning.current = false
    window.removeEventListener('beforeunload', askWhileRunning)
    update((current) => ({ ...current, settled: 0 }))
    if (newest.current.through.length > before) callbacks.current.onThrough()
  }, [trySending, update])

  const isBusy = state.files.some(isOnItsWay)
  useEffect(() => {
    if (!isBusy) return
    window.addEventListener('beforeunload', askBeforeClosing)
    return () => window.removeEventListener('beforeunload', askBeforeClosing)
  }, [isBusy])

  const actions = useMemo(() => {
    const change = (next: (current: QueueState) => QueueState): void => {
      update(next)
      void run()
    }
    return {
      add: (files: File[], waiting: ExpectedReceipt[]) =>
        change((current) => addFiles(current, files, waiting)),
      choose: (key: number, expense: ExpectedReceipt) =>
        change((current) => giveToExpense(current, key, expense)),
      leave: (keys: number[]) => change((current) => leaveInTray(current, keys)),
      takeOff: (key: number) => update((current) => takeOff(current, key)),
      retry: (keys: number[]) => change((current) => sendAgain(current, keys)),
      resume: () => change((current) => ({ ...current, heldBy: null })),
    }
  }, [run, update])

  const { files, finished, through, leftOut, heldBy } = state
  return {
    files,
    finished,
    through,
    ...countThrough(state),
    leftOut,
    heldBy,
    progress: progressOf(state),
    taken: takenBy(files),
    ...actions,
  }
}
