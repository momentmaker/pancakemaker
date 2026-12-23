import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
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
  expense: null,
})

let lastSize = 0
// Each file has its own size, because one with the same name, size and time is the same file.
const file = (name: string): File => new File(['x'.repeat(++lastSize)], name)

const ADDED: SendOutcome = { kind: 'added', place: 'expense' }
const LEFT: SendOutcome = { kind: 'added', place: 'tray' }
const FAILED: SendOutcome = { kind: 'failed', problem: 'Try again.' }
const HELD: SendOutcome = { kind: 'held', problem: 'The connection was lost.' }

interface Sent {
  name: string
  to: string
  answer: (outcome: SendOutcome) => Promise<void>
}

let sent: Sent[]
const onThrough = vi.fn()

function startQueue(): { current: ReceiptQueue } {
  const send = (sentFile: File, destination: ExpectedReceipt | 'tray'): Promise<SendOutcome> =>
    new Promise((resolve) => {
      sent.push({
        name: sentFile.name,
        to: destination === 'tray' ? 'tray' : destination.id,
        answer: (outcome) => act(async () => resolve(outcome)),
      })
    })
  return renderHook(() => useReceiptQueue(send, onThrough)).result
}

const sentNames = (): string[] => sent.map(({ name }) => name)

const states = (queue: { current: ReceiptQueue }): Record<string, string> =>
  Object.fromEntries(queue.current.files.map((item) => [item.file.name, item.state]))

const keyOf = (queue: { current: ReceiptQueue }, name: string): number =>
  queue.current.files.find((item) => item.file.name === name)!.key

const TEA = expected('tea')
const BREAD = expected('bread')
const BOOKS = expected('books')
const ALL = [TEA, BREAD, BOOKS]

beforeEach(() => {
  sent = []
  onThrough.mockClear()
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

  it('lets files of a second round pair with what still waits then', async () => {
    // #given
    const queue = startQueue()
    const twins = [expected('one', 'image.pdf'), expected('two', 'image.pdf')]
    act(() => queue.current.add([file('image.pdf')], twins))
    act(() => queue.current.choose(keyOf(queue, 'image.pdf'), twins[0]))

    // #when
    act(() => queue.current.add([file('IMAGE.pdf')], twins))
    await sent[0].answer(ADDED)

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
  })

  it('replaces a failed file with a new one of the same name', async () => {
    // #given
    const queue = startQueue()
    const photo = expected('photo', 'IMG_1.heic')
    act(() => queue.current.add([file('IMG_1.HEIC')], [photo]))
    await sent[0].answer(FAILED)

    // #when
    act(() => queue.current.add([file('IMG_1.jpg')], [photo]))

    // #then
    expect(states(queue)).toEqual({ 'IMG_1.jpg': 'sending' })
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

  it('tries a failed one again', async () => {
    // #given
    const queue = startQueue()
    const tea = file('tea.pdf')
    act(() => queue.current.add([tea], ALL))
    await sent[0].answer(FAILED)

    // #when
    act(() => queue.current.add([tea], ALL))

    // #then
    expect(states(queue)).toEqual({ 'tea.pdf': 'sending' })
    expect(queue.current.leftOut).toBe(0)
  })
})
