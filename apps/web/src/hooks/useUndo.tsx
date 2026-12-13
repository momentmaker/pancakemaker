import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { UndoToast } from '../components/UndoToast'

export interface UndoEntry {
  message: string
  undo: () => Promise<void>
}

export interface UndoContextValue {
  offerUndo: (entry: UndoEntry) => void
  undoLast: () => Promise<void>
}

const UNDO_WINDOW_MS = 6000

export const UndoContext = createContext<UndoContextValue | null>(null)

export function UndoProvider({
  children,
  durationMs = UNDO_WINDOW_MS,
}: {
  children: ReactNode
  durationMs?: number
}) {
  const [entry, setEntry] = useState<UndoEntry | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  const entryRef = useRef<UndoEntry | null>(null)

  const show = useCallback((next: UndoEntry | null) => {
    setFailure(null)
    entryRef.current = next
    setEntry(next)
  }, [])

  useEffect(() => {
    if (!entry) return
    const timer = setTimeout(() => show(null), durationMs)
    return () => clearTimeout(timer)
  }, [entry, durationMs, show])

  useEffect(() => {
    if (!failure) return
    const timer = setTimeout(() => setFailure(null), durationMs)
    return () => clearTimeout(timer)
  }, [failure, durationMs])

  const undoLast = useCallback(async () => {
    const pending = entryRef.current
    if (!pending) return
    show(null)
    try {
      await pending.undo()
    } catch (error) {
      if (!entryRef.current)
        setFailure(error instanceof Error ? error.message : 'Couldn’t undo this change.')
    }
  }, [show])

  const value = useMemo(() => ({ offerUndo: show, undoLast }), [show, undoLast])

  return (
    <UndoContext.Provider value={value}>
      {children}
      <UndoToast message={entry?.message ?? failure} onUndo={entry ? undoLast : undefined} />
    </UndoContext.Provider>
  )
}

// Null outside a provider (demo, isolated tests): callers simply skip offering undo.
export function useUndo(): UndoContextValue | null {
  return useContext(UndoContext)
}
