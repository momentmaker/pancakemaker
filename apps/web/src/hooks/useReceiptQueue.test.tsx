import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ExpectedReceipt } from '../sync/ai-api.js'
import type { SendOutcome } from '../sync/send-expected-file.js'
import { useReceiptQueue, type ReceiptQueue } from './useReceiptQueue.js'

const expected = (id: string, file_name = `${id}.pdf`): ExpectedReceipt => ({
  id,
  file_name,
  vendor: null,
  date: null,
  total: null,
  currency: null,
  expense: {
    date: '2026-12-10',
    amount: '4.50',
    currency: 'USD',
    description: id,
    category: 'Food',
    receipts: 0,
  },
})

let lastSize = 0
// Each file has its own size, because one with the same name, size and time is the same file.
const file = (name: string): File => new File(['x'.repeat(++lastSize)], name)

const ADDED: SendOutcome = { kind: 'added', place: 'expense' }
const LEFT: SendOutcome = { kind: 'added', place: 'tray' }
const FAILED: SendOutcome = { kind: 'failed', problem: 'Try again.' }
const BROKEN: SendOutcome = { ...FAILED, mayHaveArrived: true }
const RECEIVED_BEFORE: SendOutcome = { kind: 'already_received' }
const HELD: SendOutcome = {
  kind: 'held',
  problem: 'The connection was lost.',
  mayHaveArrived: true,
}

interface Sent {
  name: string
  to: string
  answer: (outcome: SendOutcome) => Promise<void>
}

let sent: Sent[]
const onThrough = vi.fn()

function startQueue(options = {}): { current: ReceiptQueue } {
  const send = (sentFile: File, destination: ExpectedReceipt | 'tray'): Promise<SendOutcome> =>
    new Promise((resolve) => {
      sent.push({
        name: sentFile.name,
        to: destination === 'tray' ? 'tray' : destination.id,
        answer: (outcome) => act(async () => resolve(outcome)),
      })
    })
  const { result, unmount } = renderHook(() => useReceiptQueue(send, onThrough), options)
  leavePage = unmount
  return result
}

let leavePage: () => void

const sentNames = (): string[] => sent.map(({ name }) => name)

const states = (queue: { current: ReceiptQueue }): Record<string, string> =>
  Object.fromEntries(queue.current.files.map((item) => [item.file.name, item.state]))

const keyOf = (queue: { current: ReceiptQueue }, name: string): number =>
  queue.current.files.find((item) => item.file.name === name)!.key

const TEA = expected('tea')
const BREAD = expected('bread')
const BOOKS = expected('books')
const ALL = [TEA, BREAD, BOOKS]
const TWINS = [expected('one', 'image.pdf'), expected('two', 'image.pdf')]

beforeEach(() => {
  sent = []
  onThrough.mockClear()
})

// A run left without an answer would go on asking before the tab closes.
afterEach(async () => {
  for (const { answer } of sent) await answer({ kind: 'stopped' })
})

describe('useReceiptQueue', () => {
  it('sends paired files one at a time', async () => {
    // #given
    const queue = startQueue()

    // #when
    act(() => queue.current.add([file('tea.pdf'), file('bread.pdf')], ALL))

    // #then
    expect(sentNames()).toEqual(['tea.pdf'])
    await sent[0].answer(ADDED)
    expect(sentNames()).toEqual(['tea.pdf', 'bread.pdf'])
  })

  it('counts the file on its way among those of this run', async () => {
    // #given
    const queue = startQueue()
    act(() => queue.current.add([file('tea.pdf'), file('bread.pdf')], ALL))
    expect(queue.current.progress).toEqual({ current: 1, total: 2 })

    // #when
    await sent[0].answer(ADDED)
    act(() => queue.current.add([file('books.pdf')], ALL))

    // #then
    expect(queue.current.progress).toEqual({ current: 2, total: 3 })
  })

  it('counts from one again in the next run', async () => {
    // #given
    const queue = startQueue()
    act(() => queue.current.add([file('tea.pdf')], ALL))
    await sent[0].answer(ADDED)
    expect(queue.current.progress).toBeNull()

    // #when
    act(() => queue.current.add([file('bread.pdf')], ALL))

    // #then
    expect(queue.current.progress).toEqual({ current: 1, total: 1 })
  })

  it('says once that the files are through', async () => {
    // #given
    const queue = startQueue()
    act(() => queue.current.add([file('tea.pdf'), file('bread.pdf')], ALL))

    // #when
    await sent[0].answer(ADDED)
    expect(onThrough).not.toHaveBeenCalled()
    await sent[1].answer(FAILED)

    // #then
    expect(onThrough).toHaveBeenCalledTimes(1)
  })

  it('has nothing to report when no file was added', async () => {
    // #given
    const queue = startQueue()
    act(() => queue.current.add([file('tea.pdf')], ALL))

    // #when
    await sent[0].answer(FAILED)

    // #then
    expect(onThrough).not.toHaveBeenCalled()
  })

  it('counts what was added and what went to Receipts to review', async () => {
    // #given
    const queue = startQueue()
    act(() => queue.current.add([file('tea.pdf'), file('bread.pdf')], ALL))

    // #when
    await sent[0].answer(ADDED)
    await sent[1].answer(LEFT)

    // #then
    expect(queue.current).toMatchObject({ added: 1, sentToTray: 1, leftInTray: 0, files: [] })
    expect(queue.current.finished).toEqual(new Set(['tea', 'bread']))
  })

  it('goes on after a file failed, and keeps that file', async () => {
    // #given
    const queue = startQueue()
    act(() => queue.current.add([file('tea.pdf'), file('bread.pdf')], ALL))

    // #when
    await sent[0].answer(FAILED)
    await sent[1].answer(ADDED)

    // #then
    expect(states(queue)).toEqual({ 'tea.pdf': 'failed' })
    expect(queue.current.files[0].problem).toBe('Try again.')
  })

  it('sends a failed file again', async () => {
    // #given
    const queue = startQueue()
    act(() => queue.current.add([file('tea.pdf')], ALL))
    await sent[0].answer(FAILED)

    // #when
    act(() => queue.current.retry([keyOf(queue, 'tea.pdf')]))
    await sent[1].answer(ADDED)

    // #then
    expect(queue.current).toMatchObject({ added: 1, files: [] })
  })

  it('fails a file whose sending breaks, and goes on', async () => {
    // #given
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const send = vi
      .fn<() => Promise<SendOutcome>>()
      .mockRejectedValueOnce(new Error('broken'))
      .mockResolvedValue(ADDED)
    const { result: queue } = renderHook(() => useReceiptQueue(send, onThrough))

    // #when
    await act(async () => queue.current.add([file('tea.pdf'), file('bread.pdf')], ALL))

    // #then
    expect(states(queue)).toEqual({ 'tea.pdf': 'failed' })
    expect(queue.current.added).toBe(1)
  })
})

describe('under StrictMode', () => {
  it('sends, counts and reports each file once', async () => {
    // #given
    const queue = startQueue({ reactStrictMode: true })

    // #when
    act(() => queue.current.add([file('tea.pdf'), file('bread.pdf')], ALL))
    await sent[0].answer(ADDED)
    await sent[1].answer(ADDED)

    // #then
    expect(sentNames()).toEqual(['tea.pdf', 'bread.pdf'])
    expect(queue.current).toMatchObject({ added: 2, files: [] })
    expect(onThrough).toHaveBeenCalledTimes(1)
  })
})

describe('closing the tab', () => {
  const isAskedFirst = (): boolean =>
    !window.dispatchEvent(new Event('beforeunload', { cancelable: true }))

  it('asks first while files are sent, in line or held', async () => {
    // #given
    const queue = startQueue()
    expect(isAskedFirst()).toBe(false)

    // #when
    act(() => queue.current.add([file('tea.pdf'), file('bread.pdf')], ALL))

    // #then
    expect(isAskedFirst()).toBe(true)
    await sent[0].answer(HELD)
    expect(isAskedFirst()).toBe(true)
  })

  it('still asks after the person left the page, until the files are through', async () => {
    // #given
    const queue = startQueue()
    act(() => queue.current.add([file('tea.pdf'), file('bread.pdf')], ALL))

    // #when
    leavePage()

    // #then
    expect(isAskedFirst()).toBe(true)
    await sent[0].answer(ADDED)
    await sent[1].answer(ADDED)
    expect(isAskedFirst()).toBe(false)
  })

  it('doesn’t ask for files that are added, failed or without an expense', async () => {
    // #given
    const queue = startQueue()
    act(() => queue.current.add([file('tea.pdf'), file('bread.pdf'), file('photo.pdf')], ALL))

    // #when
    await sent[0].answer(ADDED)
    await sent[1].answer(FAILED)

    // #then
    expect(states(queue)).toEqual({ 'bread.pdf': 'failed', 'photo.pdf': 'unpaired' })
    expect(isAskedFirst()).toBe(false)
  })
})

describe('when the server has a file for the expense already', () => {
  it.each([
    ['the connection was lost', HELD],
    ['the server broke', BROKEN],
  ])('counts it as this file when it was sent before and %s', async (_, unclear) => {
    // #given
    const queue = startQueue()
    act(() => queue.current.add([file('tea.pdf')], ALL))
    await sent[0].answer(unclear)

    // #when
    act(() => {
      queue.current.retry([keyOf(queue, 'tea.pdf')])
      queue.current.resume()
    })
    await sent[1].answer(RECEIVED_BEFORE)

    // #then
    expect(queue.current).toMatchObject({ added: 1, files: [] })
    expect(onThrough).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['the first time', []],
    ['after a clear refusal', [FAILED]],
  ])('keeps the file on the page when it was sent %s', async (_, earlier) => {
    // #given
    const queue = startQueue()
    act(() => queue.current.add([file('tea.pdf')], ALL))
    for (const outcome of earlier) {
      await sent[0].answer(outcome)
      act(() => queue.current.retry([keyOf(queue, 'tea.pdf')]))
    }

    // #when
    await sent[earlier.length].answer(RECEIVED_BEFORE)

    // #then
    expect(queue.current.added).toBe(0)
    expect(states(queue)).toEqual({ 'tea.pdf': 'unpaired' })
    expect(queue.current.files[0].problem).toBe('Another file arrived for this expense already.')
    expect(queue.current.finished).toEqual(new Set(['tea']))
  })

  it('doesn’t count a file that was sent to another expense before', async () => {
    // #given
    const queue = startQueue()
    act(() => queue.current.add([file('tea.pdf')], ALL))
    await sent[0].answer(BROKEN)
    act(() => queue.current.add([file('TEA.pdf')], ALL))
    act(() => queue.current.choose(keyOf(queue, 'TEA.pdf'), TEA))
    await sent[1].answer(ADDED)

    // #when
    act(() => queue.current.choose(keyOf(queue, 'tea.pdf'), BREAD))
    await sent[2].answer(RECEIVED_BEFORE)

    // #then
    expect(queue.current.added).toBe(1)
    expect(states(queue)).toEqual({ 'tea.pdf': 'unpaired' })
  })
})

describe('holding the queue', () => {
  it('keeps the rest waiting instead of failing each', async () => {
    // #given
    const queue = startQueue()
    act(() => queue.current.add([file('tea.pdf'), file('bread.pdf')], ALL))

    // #when
    await sent[0].answer(HELD)

    // #then
    expect(sentNames()).toEqual(['tea.pdf'])
    expect(states(queue)).toEqual({ 'tea.pdf': 'waiting', 'bread.pdf': 'waiting' })
    expect(queue.current.heldBy).toBe('The connection was lost.')
    expect(queue.current.progress).toBeNull()
  })

  it('reports what was added before', async () => {
    // #given
    const queue = startQueue()
    act(() => queue.current.add([file('tea.pdf'), file('bread.pdf')], ALL))

    // #when
    await sent[0].answer(ADDED)
    await sent[1].answer(HELD)

    // #then
    expect(onThrough).toHaveBeenCalledTimes(1)
  })

  it('goes on with the same file when resumed', async () => {
    // #given
    const queue = startQueue()
    act(() => queue.current.add([file('tea.pdf'), file('bread.pdf')], ALL))
    await sent[0].answer(HELD)

    // #when
    act(() => queue.current.resume())
    await sent[1].answer(ADDED)

    // #then
    expect(sentNames()).toEqual(['tea.pdf', 'tea.pdf', 'bread.pdf'])
    expect(queue.current.heldBy).toBeNull()
  })

  it('tries again when more files are added', async () => {
    // #given
    const queue = startQueue()
    act(() => queue.current.add([file('tea.pdf')], ALL))
    await sent[0].answer(HELD)

    // #when
    act(() => queue.current.add([file('bread.pdf')], ALL))

    // #then
    expect(sentNames()).toEqual(['tea.pdf', 'tea.pdf'])
  })

  it('stays held when the added files have nowhere to go yet', async () => {
    // #given
    const queue = startQueue()
    act(() => queue.current.add([file('tea.pdf')], ALL))
    await sent[0].answer(HELD)

    // #when
    act(() => queue.current.add([file('photo.pdf')], ALL))

    // #then
    expect(sentNames()).toEqual(['tea.pdf'])
    expect(queue.current.heldBy).toBe('The connection was lost.')
  })

  it('still leaves a file in Receipts to review, which works offline', async () => {
    // #given
    const queue = startQueue()
    act(() => queue.current.add([file('tea.pdf'), file('photo.pdf')], ALL))
    await sent[0].answer(HELD)

    // #when
    act(() => queue.current.leave([keyOf(queue, 'photo.pdf')]))
    await sent[1].answer(LEFT)

    // #then
    expect(sent.map(({ to }) => to)).toEqual(['tea', 'tray'])
    expect(queue.current).toMatchObject({
      leftInTray: 1,
      heldBy: 'The connection was lost.',
    })
  })

  it('stops for good when the account changed', async () => {
    // #given
    const queue = startQueue()
    act(() => queue.current.add([file('tea.pdf'), file('photo.pdf'), file('bread.pdf')], ALL))
    act(() => queue.current.leave([keyOf(queue, 'photo.pdf')]))

    // #when
    await sent[0].answer({ kind: 'stopped' })

    // #then
    expect(sentNames()).toEqual(['tea.pdf'])
  })
})

describe('choosing for a file', () => {
  it('sends the file to the chosen expense', async () => {
    // #given
    const queue = startQueue()
    act(() => queue.current.add([file('image.jpg')], ALL))
    expect(states(queue)).toEqual({ 'image.jpg': 'unpaired' })

    // #when
    act(() => queue.current.choose(keyOf(queue, 'image.jpg'), BREAD))

    // #then
    expect(sent[0]).toMatchObject({ name: 'image.jpg', to: 'bread' })
  })

  it('lets a file of a second round pair with what still waits once the first was added', async () => {
    // #given
    const queue = startQueue()
    act(() => queue.current.add([file('image.pdf')], TWINS))
    act(() => queue.current.choose(keyOf(queue, 'image.pdf'), TWINS[0]))
    await sent[0].answer(ADDED)

    // #when
    act(() => queue.current.add([file('IMAGE.pdf')], TWINS))

    // #then
    expect(sent.map(({ to }) => to)).toEqual(['one', 'two'])
  })

  it('offers an expense again when it was not given a file', async () => {
    // #given
    const queue = startQueue()
    act(() => queue.current.add([file('tea.pdf')], ALL))
    expect(queue.current.taken).toEqual(new Set(['tea']))

    // #when
    await sent[0].answer(FAILED)

    // #then
    expect(queue.current.taken).toEqual(new Set())
  })

  it('asks again about a failed file whose expense was given to another', async () => {
    // #given
    const queue = startQueue()
    act(() => queue.current.add([file('tea.pdf'), file('image.jpg')], ALL))
    await sent[0].answer(FAILED)

    // #when
    act(() => queue.current.choose(keyOf(queue, 'image.jpg'), TEA))

    // #then
    expect(states(queue)).toEqual({ 'tea.pdf': 'unpaired', 'image.jpg': 'sending' })
    expect(queue.current.files[0].problem).toBe('Its expense got another file.')
  })

  it('asks again about a failed file when one with the right name comes for its expense', async () => {
    // #given
    const queue = startQueue()
    act(() => queue.current.add([file('image.jpg')], ALL))
    act(() => queue.current.choose(keyOf(queue, 'image.jpg'), TEA))
    await sent[0].answer(FAILED)

    // #when
    act(() => queue.current.add([file('tea.pdf')], ALL))

    // #then
    expect(states(queue)).toEqual({ 'image.jpg': 'unpaired', 'tea.pdf': 'sending' })
    expect(queue.current.files[0].problem).toBe('Its expense got another file.')
  })

  it('leaves the choice to the person when a file without an expense has the same name', () => {
    // #given
    const queue = startQueue()
    const photo = expected('photo', 'image.jpg')
    act(() => queue.current.add([file('image.jpg'), file('image.jpg')], [photo]))

    // #when
    act(() => queue.current.add([file('image.jpg')], [photo]))

    // #then
    expect(queue.current.files.map(({ state }) => state)).toEqual([
      'unpaired',
      'unpaired',
      'unpaired',
    ])
    expect(sent).toEqual([])
  })

  it('leaves the choice to the person when a failed file has the same name', async () => {
    // #given
    const queue = startQueue()
    const photo = expected('photo', 'IMG_1.heic')
    act(() => queue.current.add([file('IMG_1.HEIC')], [photo]))
    await sent[0].answer(FAILED)

    // #when
    act(() => queue.current.add([file('IMG_1.jpg')], [photo]))

    // #then
    expect(states(queue)).toEqual({ 'IMG_1.HEIC': 'failed', 'IMG_1.jpg': 'unpaired' })
    expect(sentNames()).toEqual(['IMG_1.HEIC'])
  })

  it('leaves the choice to the person while a file with the same name is sent', async () => {
    // #given
    const queue = startQueue()
    act(() => queue.current.add([file('image.pdf')], TWINS))
    act(() => queue.current.choose(keyOf(queue, 'image.pdf'), TWINS[0]))

    // #when
    act(() => queue.current.add([file('IMAGE.pdf')], TWINS))
    await sent[0].answer(ADDED)

    // #then
    expect(states(queue)).toEqual({ 'IMAGE.pdf': 'unpaired' })
    expect(sent.map(({ to }) => to)).toEqual(['one'])
  })

  it('leaves the choice to the person while a file with the same name is in line', async () => {
    // #given
    const queue = startQueue()
    const waiting = [TEA, ...TWINS]
    act(() => queue.current.add([file('tea.pdf'), file('image.pdf')], waiting))
    act(() => queue.current.choose(keyOf(queue, 'image.pdf'), TWINS[0]))

    // #when
    act(() => queue.current.add([file('IMAGE.pdf')], waiting))
    await sent[0].answer(ADDED)
    await sent[1].answer(ADDED)

    // #then
    expect(states(queue)).toEqual({ 'IMAGE.pdf': 'unpaired' })
    expect(sent.map(({ to }) => to)).toEqual(['tea', 'one'])
  })

  it('leaves the choice to the person while a file with the same name is held', async () => {
    // #given
    const queue = startQueue()
    act(() => queue.current.add([file('image.pdf')], TWINS))
    act(() => queue.current.choose(keyOf(queue, 'image.pdf'), TWINS[0]))
    await sent[0].answer(HELD)

    // #when
    act(() => queue.current.add([file('IMAGE.pdf')], TWINS))

    // #then
    expect(states(queue)).toEqual({ 'image.pdf': 'waiting', 'IMAGE.pdf': 'unpaired' })
    expect(sent.map(({ to }) => to)).toEqual(['one'])
    expect(queue.current.heldBy).toBe('The connection was lost.')
  })

  it('leaves the choice to the person while one with the same name goes to Receipts to review', async () => {
    // #given
    const queue = startQueue()
    const photo = expected('photo', 'image.pdf')
    act(() => queue.current.add([file('image.pdf'), file('image.pdf')], [photo]))
    const [first, second] = queue.current.files.map(({ key }) => key)
    act(() => queue.current.leave([first, second]))

    // #when
    act(() => queue.current.add([file('IMAGE.pdf')], [photo]))
    await sent[0].answer(LEFT)
    await sent[1].answer(LEFT)

    // #then
    expect(states(queue)).toEqual({ 'IMAGE.pdf': 'unpaired' })
    expect(sent.map(({ to }) => to)).toEqual(['tray', 'tray'])
  })

  it('asks about a file whose expense waits no more', async () => {
    // #given
    const queue = startQueue()
    act(() => queue.current.add([file('tea.pdf')], ALL))

    // #when
    await sent[0].answer({ kind: 'not_expected' })

    // #then
    expect(states(queue)).toEqual({ 'tea.pdf': 'unpaired' })
    expect(queue.current.files[0].problem).toContain('isn’t waiting')
    expect(queue.current.finished).toEqual(new Set(['tea']))
  })

  it('can’t be added when the account has too much history', async () => {
    // #given
    const queue = startQueue()
    act(() => queue.current.add([file('tea.pdf')], ALL))

    // #when
    await sent[0].answer({ kind: 'history_too_long' })

    // #then
    expect(states(queue)).toEqual({ 'tea.pdf': 'unpaired' })
    expect(queue.current.files[0].problem).toBe(
      'It can’t be added here, because this account has more history than an AI connection can read.',
    )
  })
})

describe('what went through', () => {
  it('names each file with where it went', async () => {
    // #given
    const queue = startQueue()
    act(() => queue.current.add(['tea.pdf', 'bread.pdf', 'photo.pdf'].map(file), ALL))
    act(() => queue.current.leave([keyOf(queue, 'photo.pdf')]))

    // #when
    await sent[0].answer(ADDED)
    await sent[1].answer(LEFT)
    await sent[2].answer(LEFT)

    // #then
    expect(queue.current.through).toMatchObject([
      { fileName: 'tea.pdf', destination: TEA, place: 'expense' },
      { fileName: 'bread.pdf', destination: BREAD, place: 'tray' },
      { fileName: 'photo.pdf', destination: 'tray', place: 'tray' },
    ])
  })
})

describe('taking a file off the page', () => {
  it('forgets one without an expense and one that failed', async () => {
    // #given
    const queue = startQueue()
    act(() => queue.current.add([file('tea.pdf'), file('photo.pdf')], ALL))
    await sent[0].answer(FAILED)

    // #when
    act(() => queue.current.takeOff(keyOf(queue, 'tea.pdf')))
    act(() => queue.current.takeOff(keyOf(queue, 'photo.pdf')))

    // #then
    expect(queue.current).toMatchObject({ files: [], through: [] })
    expect(sentNames()).toEqual(['tea.pdf'])
  })

  it('leaves one that is sent, in line or held', async () => {
    // #given
    const queue = startQueue()
    act(() => queue.current.add([file('tea.pdf'), file('bread.pdf')], ALL))
    const takeOffAll = (): void =>
      act(() => queue.current.files.forEach(({ key }) => queue.current.takeOff(key)))

    // #when
    takeOffAll()

    // #then
    expect(states(queue)).toEqual({ 'tea.pdf': 'sending', 'bread.pdf': 'waiting' })
    await sent[0].answer(HELD)
    takeOffAll()
    expect(states(queue)).toEqual({ 'tea.pdf': 'waiting', 'bread.pdf': 'waiting' })
  })

  it('takes the same file again when it is chosen later', async () => {
    // #given
    const queue = startQueue()
    const photo = file('photo.pdf')
    act(() => queue.current.add([photo], ALL))
    act(() => queue.current.takeOff(keyOf(queue, 'photo.pdf')))

    // #when
    act(() => queue.current.add([photo], ALL))

    // #then
    expect(states(queue)).toEqual({ 'photo.pdf': 'unpaired' })
    expect(queue.current.leftOut).toBe(0)
  })
})

describe('choosing the same files again', () => {
  it('leaves out those that were added or are here already', async () => {
    // #given
    const queue = startQueue()
    const [tea, photo] = [file('tea.pdf'), file('photo.pdf')]
    act(() => queue.current.add([tea, photo], ALL))
    await sent[0].answer(ADDED)

    // #when
    act(() => queue.current.add([tea, photo], ALL))

    // #then
    expect(states(queue)).toEqual({ 'photo.pdf': 'unpaired' })
    expect(queue.current.leftOut).toBe(2)
  })

  it('leaves out a failed one, which has its own way to try again', async () => {
    // #given
    const queue = startQueue()
    const tea = file('tea.pdf')
    act(() => queue.current.add([tea], ALL))
    await sent[0].answer(FAILED)

    // #when
    act(() => queue.current.add([tea], ALL))

    // #then
    expect(states(queue)).toEqual({ 'tea.pdf': 'failed' })
    expect(queue.current.leftOut).toBe(1)
  })

  it('takes one file for two expenses', async () => {
    // #given
    const queue = startQueue()
    const halves = [expected('one', 'shop.pdf'), expected('two', 'shop.pdf')]
    const shop = file('shop.pdf')
    act(() => queue.current.add([shop], halves))
    act(() => queue.current.choose(keyOf(queue, 'shop.pdf'), halves[0]))
    await sent[0].answer(ADDED)

    // #when
    act(() => queue.current.add([shop], halves))

    // #then
    expect(states(queue)).toEqual({ 'shop.pdf': 'unpaired' })
    act(() => queue.current.choose(keyOf(queue, 'shop.pdf'), halves[1]))
    await sent[1].answer(ADDED)
    expect(sent.map(({ to }) => to)).toEqual(['one', 'two'])
    expect(queue.current).toMatchObject({ added: 2, leftOut: 0 })
  })
})
