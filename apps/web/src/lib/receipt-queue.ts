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
  /** The expected receipts it was sent for without a clear answer. */
  unanswered: string[]
}

export interface ThroughFile {
  key: number
  fileName: string
  /** Where it was sent. */
  destination: Destination
  /** The server puts the file of a deleted expense in Receipts to review. */
  place: 'expense' | 'tray'
}

export interface QueueState {
  files: ChosenFile[]
  /** The expected receipts that wait no more, which a list loaded earlier can still have. */
  finished: ReadonlySet<string>
  /** Files that went through, to know them when they’re chosen again. */
  sent: ReadonlySet<string>
  /** In the order they went through. */
  through: ThroughFile[]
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
  through: [],
  leftOut: 0,
  heldBy: null,
  settled: 0,
  nextKey: 0,
}

const NO_LONGER_WAITING = 'Its expense isn’t waiting for this file any more.'
const GOT_ANOTHER_FILE = 'Its expense got another file.'
const RECEIVED_ANOTHER = 'Another file arrived for this expense already.'
const HISTORY_TOO_LONG =
  'It can’t be added here, because this account has more history than an AI connection can read.'

// Phones give many photos the same name, so the name alone doesn’t tell.
const identify = ({ name, size, lastModified }: File): string => `${size}/${lastModified}/${name}`

const toIdentity = ({ file }: ChosenFile): string => identify(file)

const expenseOf = ({ destination }: ChosenFile): ExpectedReceipt | null =>
  destination === 'tray' ? null : destination

export const isOnItsWay = ({ state }: ChosenFile): boolean =>
  state === 'waiting' || state === 'sending'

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

const isUndecided = ({ state }: ChosenFile): boolean => state === 'unpaired' || state === 'failed'

/** A failed file doesn’t keep its expense. When another file gets it, the person decides again. */
const releaseFailed = (files: ChosenFile[], given: ReadonlySet<string>): ChosenFile[] =>
  files.map((item) => {
    const expense = item.state === 'failed' ? expenseOf(item) : null
    return expense && given.has(expense.id) ? askAgain(item, GOT_ANOTHER_FILE) : item
  })

export function addFiles(
  state: QueueState,
  chosen: File[],
  waiting: ExpectedReceipt[],
): QueueState {
  const taken = takenBy(state.files)
  const free = waiting.filter(({ id }) => !taken.has(id) && !state.finished.has(id))
  const here = new Set(state.files.filter(isUndecided).map(toIdentity))
  const sent = new Set([...state.sent, ...state.files.filter(isOnItsWay).map(toIdentity)])

  // One receipt can belong to two expenses, so a file can be needed again after it was sent.
  const isNeeded = (file: File): boolean =>
    !here.has(identify(file)) &&
    (!sent.has(identify(file)) || free.some((one) => isSameFileName(file.name, one.file_name)))
  const files = chosen.filter(isNeeded)
  // A name on the page already isn’t unique, wherever that file is going.
  const { paired } = pairFiles([...state.files.map(({ file }) => file), ...files], free)

  const added = files.map((file, index): ChosenFile => {
    const pairedId = sent.has(identify(file)) ? undefined : paired.get(state.files.length + index)
    const destination = free.find(({ id }) => id === pairedId) ?? null
    return {
      key: state.nextKey + index,
      file,
      destination,
      state: destination ? 'waiting' : 'unpaired',
      problem: null,
      unanswered: [],
    }
  })
  const given = takenBy(added)
  return {
    ...state,
    files: [...releaseFailed(state.files, given), ...added],
    leftOut: chosen.length - files.length,
    heldBy: given.size > 0 ? null : state.heldBy,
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
    files: releaseFailed(state.files, new Set([expense.id])).map((item) =>
      item.key === key ? { ...item, destination: expense, state: 'waiting', problem: null } : item,
    ),
  }
}

/** Forgets a file without storing it. One that is on its way stays. */
export function takeOff(state: QueueState, key: number): QueueState {
  return {
    ...state,
    files: state.files.filter((item) => item.key !== key || !isUndecided(item)),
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

interface ThroughCounts {
  added: number
  /** Files of deleted expenses, which the server put in Receipts to review. */
  sentToTray: number
  /** Files that the person left there. */
  leftInTray: number
}

export function countThrough({ through }: QueueState): ThroughCounts {
  const added = through.filter(({ place }) => place === 'expense').length
  const leftInTray = through.filter(({ destination }) => destination === 'tray').length
  return { added, leftInTray, sentToTray: through.length - added - leftInTray }
}

/** The file that the server has already can be this one, when its earlier answer got lost. */
function readOutcome(item: ChosenFile, outcome: SendOutcome): SendOutcome {
  const receipt = expenseOf(item)
  const isThisFile =
    outcome.kind === 'already_received' && receipt && item.unanswered.includes(receipt.id)
  return isThisFile ? { kind: 'added', place: receipt.expense ? 'expense' : 'tray' } : outcome
}

function withAnswer(item: ChosenFile, outcome: SendOutcome): ChosenFile {
  const receipt = expenseOf(item)
  const isUnclear = 'mayHaveArrived' in outcome && outcome.mayHaveArrived
  return isUnclear && receipt ? { ...item, unanswered: [...item.unanswered, receipt.id] } : item
}

export function settle(state: QueueState, sent: ChosenFile, answer: SendOutcome): QueueState {
  const outcome = readOutcome(sent, answer)
  const item = withAnswer(sent, outcome)
  const expense = expenseOf(item)
  const finished = expense ? new Set([...state.finished, expense.id]) : state.finished
  const settled = state.settled + 1
  switch (outcome.kind) {
    case 'added':
      return {
        ...state,
        files: state.files.filter(({ key }) => key !== item.key),
        finished,
        sent: new Set([...state.sent, toIdentity(item)]),
        through: [
          ...state.through,
          {
            key: item.key,
            fileName: item.file.name,
            destination: expense ?? 'tray',
            place: outcome.place,
          },
        ],
        settled,
      }
    case 'failed':
      return {
        ...state,
        files: replaceFile(state, { ...item, state: 'failed', problem: outcome.problem }),
        settled,
      }
    case 'already_received':
    case 'not_expected': {
      const problem = outcome.kind === 'not_expected' ? NO_LONGER_WAITING : RECEIVED_ANOTHER
      return { ...state, files: replaceFile(state, askAgain(item, problem)), finished, settled }
    }
    case 'history_too_long':
      return { ...state, files: replaceFile(state, askAgain(item, HISTORY_TOO_LONG)), settled }
    case 'held':
    case 'stopped':
      return {
        ...state,
        files: replaceFile(state, { ...item, state: 'waiting' }),
        heldBy: outcome.kind === 'held' ? outcome.problem : 'Not every file was added.',
      }
  }
}
