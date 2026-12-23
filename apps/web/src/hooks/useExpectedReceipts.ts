import { useCallback, useRef, useState } from 'react'
import { getExpectedReceipts, whatToDo, type AskAi, type ExpectedReceipts } from '../sync/ai-api'
import type { ApiResult } from '../sync/api-client'
import { useLoadOnReturn } from './useLoadOnReturn'

/** 'none' stands for a batch that this account doesn’t have. */
type Loaded = ExpectedReceipts | 'none' | 'history_too_long'

interface ExpectedReceiptsState {
  loaded: Loaded | null
  /** What to do about the newest request, which failed. */
  problem: string | null
  load: () => Promise<void>
  /** Why the newest answer says that the batch takes no files, also before a render shows it. */
  whyClosed: () => ClosedReason | null
}

type ClosedReason = 'not_expected' | 'history_too_long'

function whyBatchIsClosed(loaded: Loaded | null): ClosedReason | null {
  if (loaded === null) return null
  if (loaded === 'history_too_long') return loaded
  return loaded === 'none' || loaded.batch.undone_at !== null ? 'not_expected' : null
}

function readAnswer(result: ApiResult<ExpectedReceipts>): Loaded | null {
  if (result.success) return result.data
  if (result.code === 'history_too_long') return result.code
  return result.status === 404 ? 'none' : null
}

export function useExpectedReceipts(batchId: string, ask: AskAi): ExpectedReceiptsState {
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const newest = useRef<Loaded | null>(null)
  const asked = useRef(0)

  const load = useCallback(async (): Promise<void> => {
    const request = ++asked.current
    const result = await ask(() => getExpectedReceipts(batchId))
    if (!result || request !== asked.current) return
    const answer = readAnswer(result)
    if (!result.success && !answer) {
      setProblem(whatToDo(result))
      return
    }
    newest.current = answer
    setLoaded(answer)
    setProblem(null)
  }, [ask, batchId])

  useLoadOnReturn(load)

  const whyClosed = useCallback(() => whyBatchIsClosed(newest.current), [])

  return { loaded, problem, load, whyClosed }
}
