import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { Link } from 'react-router-dom'
import { AiBatchCard, type LoadedBatch } from '../components/AiBatchCard'
import { EmptyState } from '../components/EmptyState'
import { LoadButton } from '../components/LoadButton'
import { useFocusOnAdded } from '../hooks/useFocusOnAdded'
import { focusHeadingIfLost } from '../lib/focus'
import {
  AI_OFF,
  getAiBatches,
  getAiChanges,
  whatToDo,
  type AiBatchPage,
  type AiChangePage,
  type AskAi,
} from '../sync/ai-api'
import {
  getStoredToken,
  getStoredUserEmail,
  isSignedInAs,
  type ApiResult,
} from '../sync/api-client'
import { useSync } from '../sync/SyncContext'

interface LoadedPage {
  batches: LoadedBatch[]
  next_cursor: string | null
}

const loadedBy = (request: number, page: AiBatchPage): LoadedPage => ({
  ...page,
  batches: page.batches.map((batch) => ({ ...batch, request })),
})

const newerOf = (a: LoadedBatch, b: LoadedBatch): LoadedBatch => (a.request > b.request ? a : b)

// Coming back to the page loads the first page again. The pages after it stay.
function withNewestPage(current: LoadedPage | null, newest: LoadedPage): LoadedPage {
  if (!current) return newest
  const earlier = new Map(current.batches.map((batch) => [batch.id, batch]))
  const batches = newest.batches.map((batch) => {
    const shown = earlier.get(batch.id)
    earlier.delete(batch.id)
    return shown ? newerOf(shown, batch) : batch
  })
  if (earlier.size === current.batches.length) return newest
  return { batches: [...batches, ...earlier.values()], next_cursor: current.next_cursor }
}

interface SignedInAiActivityProps {
  email: string
  onAccountChanged: () => void
}

function SignedInAiActivity({ email, onAccountChanged }: SignedInAiActivityProps): ReactNode {
  const { forceSync } = useSync()
  const [loaded, setLoaded] = useState<LoadedPage | null>(null)
  const [isOff, setIsOff] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const [moreProblem, setMoreProblem] = useState<string | null>(null)
  const isRetrying = useRef(false)
  const { list, focusItem } = useFocusOnAdded(loaded?.batches.length ?? 0)
  // An answer is for the moment it was asked for, so an older one must not replace a newer one.
  const asked = useRef(0)
  const outdated = useRef(0)

  const ask = useCallback<AskAi>(
    async (call) => {
      const isCurrent = (): boolean => {
        if (isSignedInAs(email)) return true
        onAccountChanged()
        return false
      }
      if (!isCurrent()) return null
      const result = await call()
      if (!isCurrent()) return null
      if (!result.success && result.code === AI_OFF) {
        setIsOff(true)
        return null
      }
      if (!result.success && result.status === 401) void forceSync()
      return result
    },
    [email, forceSync, onAccountChanged],
  )

  const load = useCallback(async (): Promise<void> => {
    const request = ++asked.current
    const result = await ask(() => getAiBatches())
    if (!result || request <= outdated.current) return
    if (!result.success) {
      setProblem(`Couldn’t load AI activity. ${whatToDo(result)}`)
      return
    }
    outdated.current = request
    setIsOff(false)
    setProblem(null)
    setLoaded((current) => withNewestPage(current, loadedBy(request, result.data)))
  }, [ask])

  useEffect(() => {
    const reload = (): void => void load()
    const reloadWhenVisible = (): void => {
      if (document.visibilityState === 'visible') reload()
    }
    reload()
    document.addEventListener('visibilitychange', reloadWhenVisible)
    window.addEventListener('online', reload)
    return () => {
      document.removeEventListener('visibilitychange', reloadWhenVisible)
      window.removeEventListener('online', reload)
    }
  }, [load])

  // The button that had focus is gone by now.
  useLayoutEffect(() => {
    if (loaded && isRetrying.current) focusHeadingIfLost()
    if (loaded) isRetrying.current = false
  }, [loaded])

  function retry(): Promise<void> {
    isRetrying.current = true
    return load()
  }

  async function loadMore(cursor: string): Promise<void> {
    const request = ++asked.current
    const result = await ask(() => getAiBatches(cursor))
    if (!result) return
    if (!result.success) {
      setMoreProblem(`Couldn’t load more. ${whatToDo(result)}`)
      return
    }
    setMoreProblem(null)
    focusItem(loaded?.batches.length ?? 0)
    setLoaded((current) =>
      current?.next_cursor === cursor
        ? {
            ...result.data,
            batches: [...current.batches, ...loadedBy(request, result.data).batches],
          }
        : current,
    )
  }

  async function reloadBatch(id: string): Promise<ApiResult<AiChangePage> | null> {
    const request = ++asked.current
    const result = await ask(() => getAiChanges(id))
    if (result?.success) {
      const reloaded = { ...result.data.batch, request }
      setLoaded(
        (current) =>
          current && {
            ...current,
            batches: current.batches.map((batch) =>
              batch.id === id ? newerOf(batch, reloaded) : batch,
            ),
          },
      )
    }
    return result
  }

  const dropEarlierLists = (): number => {
    outdated.current = asked.current
    return asked.current
  }

  if (isOff) {
    return (
      <p className="mt-6 text-sm text-text-secondary">
        AI activity isn’t available on this server.
      </p>
    )
  }
  if (!loaded) {
    return problem ? (
      <LoadButton problem={problem} onLoad={retry}>
        Try again
      </LoadButton>
    ) : (
      <p role="status" className="mt-6 text-sm text-text-secondary">
        Loading AI activity…
      </p>
    )
  }

  const { batches, next_cursor: cursor } = loaded
  if (batches.length === 0) {
    return (
      <div className="mt-6">
        <EmptyState message="Nothing here yet. When an AI app you connected changes your expenses, you can see and undo it here." />
      </div>
    )
  }
  const newestToUndo = batches.findIndex((batch) => batch.can_undo)
  return (
    <>
      <ul ref={list} aria-label="AI activity" className="mt-6 space-y-3">
        {batches.map((batch, index) => (
          <li key={batch.id} tabIndex={-1} className="rounded-lg focus-visible:outline-neon-cyan">
            <AiBatchCard
              batch={batch}
              hasNewerToUndo={newestToUndo < index}
              ask={ask}
              onUndoAnswered={dropEarlierLists}
              onReload={reloadBatch}
            />
          </li>
        ))}
      </ul>
      {cursor && (
        <LoadButton problem={moreProblem} onLoad={() => loadMore(cursor)}>
          Show more
        </LoadButton>
      )}
    </>
  )
}

export function AiActivity(): ReactNode {
  // Signing in and out changes the sync status, which renders this again.
  useSync()
  const [, renderAgain] = useReducer((count: number) => count + 1, 0)
  const email = getStoredToken() === null ? null : getStoredUserEmail()
  const wasSignedIn = useRef(false)

  useLayoutEffect(() => {
    if (wasSignedIn.current && !email) focusHeadingIfLost()
    wasSignedIn.current = email !== null
  }, [email])

  return (
    <div>
      <Link
        to="/settings"
        className="inline-flex min-h-8 items-center text-sm text-text-secondary hover:text-neon-cyan"
      >
        ← Settings
      </Link>
      <h1 className="mt-3 font-mono text-2xl font-bold text-neon-cyan">AI activity</h1>
      {email ? (
        <>
          <p className="mt-1 text-sm text-text-secondary">
            What your AI apps changed, newest first. You can undo it for 90 days.
          </p>
          <SignedInAiActivity key={email} email={email} onAccountChanged={renderAgain} />
        </>
      ) : (
        <p className="mt-6 text-sm text-text-secondary">
          AI activity isn’t available until you sign in.{' '}
          <Link to="/auth/login" className="text-neon-cyan hover:underline">
            Sign in
          </Link>
        </p>
      )}
    </div>
  )
}
