import { withTimeout } from '../with-timeout'

const AT_A_TIME = 4
const TIMEOUT_MS = 2 * 60_000

interface CollectOptions {
  download: (id: string, signal: AbortSignal) => Promise<Blob | null>
  onProgress: (done: number) => void
  signal: AbortSignal
}

/** An ID that isn't in the result has failed. */
export async function collectFiles(
  ids: string[],
  { download, onProgress, signal }: CollectOptions,
): Promise<Map<string, Blob>> {
  const files = new Map<string, Blob>()
  const queue = [...ids]
  let done = 0

  async function work(): Promise<void> {
    for (;;) {
      const id = queue.shift()
      if (id === undefined || signal.aborted) return
      const file = await withTimeout(signal, TIMEOUT_MS, (timed) => download(id, timed)).catch(
        () => null,
      )
      if (signal.aborted) return
      if (file && file.size > 0) files.set(id, file)
      onProgress(++done)
    }
  }

  await Promise.all(Array.from({ length: AT_A_TIME }, work))
  return files
}
