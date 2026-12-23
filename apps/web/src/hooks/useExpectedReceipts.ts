import { useCallback, useRef, useState } from 'react'
import { getExpectedReceipts, whatToDo, type AskAi, type ExpectedReceipts } from '../sync/ai-api'
import { useLoadOnReturn } from './useLoadOnReturn'

/** 'none' stands for a batch that this account doesn’t have. */
type Loaded = ExpectedReceipts | 'none'

interface ExpectedReceiptsState {
  loaded: Loaded | null
  /** What to do about the newest request, which failed. */
  problem: string | null
  load: () => Promise<void>
  /** Whether the newest answer says that the batch takes no files, also before a render shows it. */
  isClosed: () => boolean
}

const isClosedBatch = (loaded: Loaded | null): boolean =>
  loaded === 'none' || (loaded !== null && loaded.batch.undone_at !== null)

export function useExpectedReceipts(batchId: string, ask: AskAi): ExpectedReceiptsState {
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const newest = useRef<Loaded | null>(null)
  const asked = useRef(0)

  const load = useCallback(async (): Promise<void> => {
    const request = ++asked.current
    const result = await ask(() => getExpectedReceipts(batchId))
    if (!result || request !== asked.current) return
    if (!result.success && result.status !== 404) {
      setProblem(whatToDo(result))
      return
    }
    newest.current = result.success ? result.data : 'none'
    setLoaded(newest.current)
    setProblem(null)
  }, [ask, batchId])

  useLoadOnReturn(load)

  const isClosed = useCallback((): boolean => isClosedBatch(newest.current), [])

  return { loaded, problem, load, isClosed }
}
