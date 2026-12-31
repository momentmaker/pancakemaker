import { useCallback, useRef } from 'react'

export type InTurn = (task: () => Promise<void>) => Promise<void>

/** Runs each task once the ones before it have ended, also when one of them fails. */
export function useTurns(): InTurn {
  const last = useRef<Promise<void>>(Promise.resolve())
  return useCallback((task) => {
    const turn = last.current.then(task)
    last.current = turn.catch(() => {})
    return turn
  }, [])
}
