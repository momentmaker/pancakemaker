import {
  createContext,
  lazy,
  Suspense,
  useCallback,
  useContext,
  useRef,
  useState,
  type ReactNode,
} from 'react'

const ExpenseEditor = lazy(() => import('../components/ExpenseEditor'))
const ExpenseEditorContext = createContext<((id: string) => void) | null>(null)

export function ExpenseEditorProvider({ children }: { children: ReactNode }) {
  const [id, setId] = useState<string | null>(null)
  const opener = useRef<HTMLElement | null>(null)
  const open = useCallback((id: string) => {
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
    setId(id)
  }, [])
  const close = useCallback(() => {
    const previous = opener.current
    setId(null)
    requestAnimationFrame(() => {
      if (previous?.isConnected) previous.focus({ preventScroll: true })
    })
  }, [])
  return (
    <ExpenseEditorContext.Provider value={open}>
      {children}
      {id && (
        <Suspense
          fallback={
            <p
              role="status"
              className="fixed bottom-20 right-4 z-50 rounded-md bg-bg-card p-3 text-sm"
            >
              Opening expense…
            </p>
          }
        >
          <ExpenseEditor key={id} id={id} onClose={close} />
        </Suspense>
      )}
    </ExpenseEditorContext.Provider>
  )
}

export function useExpenseEditor() {
  return useContext(ExpenseEditorContext)
}
