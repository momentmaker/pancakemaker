import type { ExpectedReceipt } from '../sync/ai-api.js'
import type { SendOutcome } from '../sync/send-expected-file.js'
import { isSameFileName, pairFiles } from './pair-files.js'

export type Destination = ExpectedReceipt | 'tray'

export interface ChosenFile {
  key: number
  file: File
  /** Null while the person has to choose. */
  destination: Destination | null
  state: 'unpaired' | 'waiting' | 'sending' | 'failed'
  problem: string | null
}

export interface QueueState {
  files: ChosenFile[]
  /** The expected receipts that wait no more, which a list loaded earlier can still have. */
  finished: ReadonlySet<string>
  /** Files that went through, to know them when they’re chosen again. */
  sent: ReadonlySet<string>
  added: number
  /** Files of deleted expenses, which the server put in Receipts to review. */
  sentToTray: number
  /** Files that the person left there. */
  leftInTray: number
  /** How many files of the last choice were here already. */
  leftOut: number
  /** Why files wait that would all fail now. */
  heldBy: string | null
  /** How many files this run is done with. */
  settled: number
  nextKey: number
}

export const EMPTY_QUEUE: QueueState = {
  files: [],
  finished: new Set(),
  sent: new Set(),
  added: 0,
  sentToTray: 0,
  leftInTray: 0,
  leftOut: 0,
  heldBy: null,
  settled: 0,
  nextKey: 0,
}

const NO_LONGER_WAITING = 'Its expense isn’t waiting for a receipt any more.'

// Phones give many photos the same name, so the name alone doesn’t tell.
const identify = ({ name, size, lastModified }: File): string => `${size}/${lastModified}/${name}`

const expenseOf = ({ destination }: ChosenFile): ExpectedReceipt | null =>
  destination === 'tray' ? null : destination

const isOnItsWay = ({ state }: ChosenFile): boolean => state === 'waiting' || state === 'sending'

const askAgain = (item: ChosenFile, problem: string | null): ChosenFile => ({
  ...item,
  destination: null,
  state: 'unpaired',
  problem,
})

/** The expected receipts that a file is on its way to. */
export function takenBy(files: ChosenFile[]): ReadonlySet<string> {
  const taken = files.filter(isOnItsWay).flatMap((item) => expenseOf(item)?.id ?? [])
  return new Set(taken)
}

export function addFiles(
  state: QueueState,
  chosen: File[],
  waiting: ExpectedReceipt[],
): QueueState {
  const kept = state.files.filter(({ state }) => state !== 'failed').map(({ file }) => file)
  const known = new Set([...state.sent, ...kept.map(identify)])
  const files = chosen.filter((file) => !known.has(identify(file)))
  const again = new Set(files.map(identify))
  const taken = takenBy(state.files)
  const free = waiting.filter(({ id }) => !taken.has(id) && !state.finished.has(id))
  const { paired } = pairFiles(files, free)
  const pairedIds = new Set(paired.values())

  const earlier = state.files.flatMap((item) => {
    if (item.state !== 'failed') return [item]
    const expense = expenseOf(item)
    if (again.has(identify(item.file))) return []
    if (!expense || !pairedIds.has(expense.id)) return [item]
    return isSameFileName(item.file.name, expense.file_name) ? [] : [askAgain(item, null)]
  })
  const added = files.map((file, index): ChosenFile => {
    const destination = free.find(({ id }) => id === paired.get(index)) ?? null
    return {
      key: state.nextKey + index,
      file,
      destination,
      state: destination ? 'waiting' : 'unpaired',
      problem: null,
    }
  })
  return {
    ...state,
    files: [...earlier, ...added],
    leftOut: chosen.length - files.length,
    heldBy: paired.size > 0 ? null : state.heldBy,
    nextKey: state.nextKey + files.length,
  }
}

export function giveToExpense(
  state: QueueState,
  key: number,
  expense: ExpectedReceipt,
): QueueState {
  return {
    ...state,
    heldBy: null,
    files: state.files.map((item) => {
      if (item.key === key) {
        return { ...item, destination: expense, state: 'waiting', problem: null }
      }
      const isReplaced = item.state === 'failed' && expenseOf(item)?.id === expense.id
      return isReplaced ? askAgain(item, null) : item
    }),
  }
}

/** Works while the others are held, because the device keeps the file until it can send it. */
export function leaveInTray(state: QueueState, keys: number[]): QueueState {
  return {
    ...state,
    files: state.files.map((item) =>
      keys.includes(item.key)
        ? { ...item, destination: 'tray', state: 'waiting', problem: null }
        : item,
    ),
  }
}

export function sendAgain(state: QueueState, keys: number[]): QueueState {
  return {
    ...state,
    heldBy: null,
    files: state.files.map((item) =>
      keys.includes(item.key) && item.state === 'failed'
        ? { ...item, state: 'waiting', problem: null }
        : item,
    ),
  }
}

export function nextToSend(
  state: QueueState,
): (ChosenFile & { destination: Destination }) | undefined {
  return state.files.find(
    (item): item is ChosenFile & { destination: Destination } =>
      item.state === 'waiting' &&
      item.destination !== null &&
      (state.heldBy === null || item.destination === 'tray'),
  )
}

const replaceFile = (state: QueueState, changed: ChosenFile): ChosenFile[] =>
  state.files.map((item) => (item.key === changed.key ? changed : item))

export function markSending(state: QueueState, item: ChosenFile): QueueState {
  return { ...state, files: replaceFile(state, { ...item, state: 'sending' }) }
}

export function settle(state: QueueState, item: ChosenFile, outcome: SendOutcome): QueueState {
  const expense = expenseOf(item)
  const finished = expense ? new Set([...state.finished, expense.id]) : state.finished
  const settled = state.settled + 1
  switch (outcome.kind) {
    case 'added':
      return {
        ...state,
        files: state.files.filter(({ key }) => key !== item.key),
        finished,
        sent: new Set([...state.sent, identify(item.file)]),
        added: state.added + (outcome.place === 'expense' ? 1 : 0),
        sentToTray: state.sentToTray + (outcome.place === 'tray' && expense ? 1 : 0),
        leftInTray: state.leftInTray + (expense ? 0 : 1),
        settled,
      }
    case 'failed':
      return {
        ...state,
        files: replaceFile(state, { ...item, state: 'failed', problem: outcome.problem }),
        settled,
      }
    case 'not_expected':
      return {
        ...state,
        files: replaceFile(state, askAgain(item, NO_LONGER_WAITING)),
        finished,
        settled,
      }
    case 'held':
    case 'stopped':
      return {
        ...state,
        files: replaceFile(state, { ...item, state: 'waiting' }),
        heldBy: outcome.kind === 'held' ? outcome.problem : 'Not every file was added.',
      }
  }
}
