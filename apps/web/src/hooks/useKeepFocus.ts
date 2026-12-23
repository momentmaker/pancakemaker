import { useEffect, useLayoutEffect, useRef } from 'react'
import { focusHeadingIfLost } from '../lib/focus'

/** Moves focus to the heading whenever the focused control leaves the page. */
export function useKeepFocus(): void {
  const focused = useRef<EventTarget | null>(null)

  useEffect(() => {
    const remember = ({ target }: FocusEvent): void => {
      focused.current = target
    }
    document.addEventListener('focusin', remember)
    return () => document.removeEventListener('focusin', remember)
  }, [])

  useLayoutEffect(() => {
    if (focused.current instanceof Element && !focused.current.isConnected) focusHeadingIfLost()
  })
}
