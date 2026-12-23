import { useLayoutEffect, useRef, type RefObject } from 'react'

interface FocusItem {
  list: RefObject<HTMLUListElement | null>
  /** Call it before the list changes. */
  focusItem: (index: number) => void
}

/**
 * Moves focus to an item once the list has another length, as the pressed button may be gone.
 * `orElse` says what gets focus when the list has no item at that place.
 */
export function useFocusItem(length: number, orElse: 'first' | 'nothing' = 'nothing'): FocusItem {
  const list = useRef<HTMLUListElement>(null)
  const next = useRef<number | null>(null)

  useLayoutEffect(() => {
    if (next.current === null) return
    const items = list.current?.children
    const item = items?.[next.current] ?? (orElse === 'first' ? items?.[0] : undefined)
    if (item instanceof HTMLElement) item.focus()
    next.current = null
  }, [length, orElse])

  return {
    list,
    focusItem: (index) => {
      next.current = index
    },
  }
}
