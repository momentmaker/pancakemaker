import { useLayoutEffect, useRef, type RefObject } from 'react'

/** Moves focus to the first added item, because the button that loaded it may be gone. */
export function useFocusOnAdded(length: number): {
  list: RefObject<HTMLUListElement | null>
  focusItem: (index: number) => void
} {
  const list = useRef<HTMLUListElement>(null)
  const next = useRef<number | null>(null)

  useLayoutEffect(() => {
    if (next.current === null) return
    const item = list.current?.children[next.current]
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
