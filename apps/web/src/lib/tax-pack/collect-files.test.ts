import { afterEach, describe, expect, it, vi } from 'vitest'
import { collectFiles } from './collect-files.js'

const file = new Blob(['receipt'])
const ids = (count: number): string[] => Array.from({ length: count }, (_, n) => `r${n}`)

// Downloads that end when the test says so.
function heldDownloads() {
  const waiting: { id: string; signal: AbortSignal; finish: (file: Blob | null) => void }[] = []
  const download = (id: string, signal: AbortSignal): Promise<Blob | null> =>
    new Promise((resolve) => {
      waiting.push({ id, signal, finish: resolve })
      signal.addEventListener('abort', () => resolve(null))
    })
  return { waiting, download }
}

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve))

afterEach(() => {
  vi.useRealTimers()
})

describe('collectFiles', () => {
  it('downloads four files at a time', async () => {
    // #given
    const { waiting, download } = heldDownloads()

    // #when
    void collectFiles(ids(6), {
      download,
      onProgress: vi.fn(),
      signal: new AbortController().signal,
    })
    await settle()
    const atFirst = waiting.map(({ id }) => id)
    waiting[2].finish(file)
    await settle()

    // #then
    expect([atFirst, waiting.map(({ id }) => id)]).toEqual([
      ['r0', 'r1', 'r2', 'r3'],
      ['r0', 'r1', 'r2', 'r3', 'r4'],
    ])
  })

  it('returns every file under its ID and reports each one', async () => {
    // #given
    const onProgress = vi.fn()

    // #when
    const files = await collectFiles(ids(6), {
      download: async () => file,
      onProgress,
      signal: new AbortController().signal,
    })

    // #then
    expect([...files.keys()].sort()).toEqual(ids(6))
    expect(onProgress.mock.calls.flat()).toEqual([1, 2, 3, 4, 5, 6])
  })

  it('leaves out the files that fail or are empty, and gets the others', async () => {
    // #when
    const files = await collectFiles(ids(6), {
      download: async (id) => {
        if (id === 'r1') return null
        if (id === 'r2') throw new Error('broken')
        return id === 'r3' ? new Blob([]) : file
      },
      onProgress: vi.fn(),
      signal: new AbortController().signal,
    })

    // #then
    expect([...files.keys()].sort()).toEqual(['r0', 'r4', 'r5'])
  })

  it('stops the downloads under way and starts no more on cancel', async () => {
    // #given
    const { waiting, download } = heldDownloads()
    const cancel = new AbortController()
    const collecting = collectFiles(ids(6), {
      download,
      onProgress: vi.fn(),
      signal: cancel.signal,
    })
    await settle()

    // #when
    cancel.abort()
    await collecting

    // #then
    expect(waiting.map(({ signal }) => signal.aborted)).toEqual([true, true, true, true])
  })

  it('gives up on a download that hangs', async () => {
    // #given
    vi.useFakeTimers()
    const { download } = heldDownloads()

    // #when
    const collecting = collectFiles(ids(1), {
      download,
      onProgress: vi.fn(),
      signal: new AbortController().signal,
    })
    await vi.advanceTimersByTimeAsync(120_000)

    // #then
    expect((await collecting).size).toBe(0)
  })
})
