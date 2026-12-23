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
import { createPortal } from 'react-dom'
import type { UndoEntry } from '@pancakemaker/ledger/undo-entry'
import { UndoToast } from '../components/UndoToast'

export type { UndoEntry }

// Without undo it is only a message.
export type ToastEntry = Pick<UndoEntry, 'message'> & Partial<Pick<UndoEntry, 'undo'>>

export interface UndoContextValue {
  offerUndo: (entry: ToastEntry) => void
  undoLast: () => Promise<void>
}

const UNDO_WINDOW_MS = 6000

export const UndoContext = createContext<UndoContextValue | null>(null)

// A modal dialog makes everything outside it unclickable, so an open one hosts the toast.
export const ToastHostContext = createContext<((host: HTMLElement | null) => void) | null>(null)

export function UndoProvider({
  children,
  durationMs = UNDO_WINDOW_MS,
}: {
  children: ReactNode
  durationMs?: number
}) {
  const [entry, setEntry] = useState<ToastEntry | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  const [host, setHost] = useState<HTMLElement | null>(null)
  const entryRef = useRef<ToastEntry | null>(null)

  const show = useCallback((next: ToastEntry | null) => {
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
    if (!pending?.undo) return
    show(null)
    try {
      await pending.undo()
    } catch (error) {
      if (!entryRef.current)
        setFailure(error instanceof Error ? error.message : 'Couldn’t undo this change.')
    }
  }, [show])

  const value = useMemo(() => ({ offerUndo: show, undoLast }), [show, undoLast])

  const toast = (
    <UndoToast message={entry?.message ?? failure} onUndo={entry?.undo ? undoLast : undefined} />
  )

  return (
    <UndoContext.Provider value={value}>
      <ToastHostContext.Provider value={setHost}>{children}</ToastHostContext.Provider>
      {host ? createPortal(toast, host) : toast}
    </UndoContext.Provider>
  )
}

// Null outside a provider (demo, isolated tests): callers simply skip offering undo.
export function useUndo(): UndoContextValue | null {
  return useContext(UndoContext)
}
