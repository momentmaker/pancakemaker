import { useLayoutEffect, useRef, type RefObject } from 'react'

interface FocusItem {
  list: RefObject<HTMLUListElement | null>
  /** Call it before the list changes. Without an item at this place, the first one gets focus. */
  focusItem: (index: number) => void
}

/** Moves focus to an item once the list has another length, as the pressed button may be gone. */
export function useFocusItem(length: number): FocusItem {
  const list = useRef<HTMLUListElement>(null)
  const next = useRef<number | null>(null)

  useLayoutEffect(() => {
    if (next.current === null) return
    const items = list.current?.children
    const item = items?.[next.current] ?? items?.[0]
    if (item instanceof HTMLElement) item.focus()
    next.current = null
  }, [length])

  return {
    list,
    focusItem: (index) => {
      next.current = index
    },
  }
}
