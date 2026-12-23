import { useLayoutEffect, useRef, type RefObject } from 'react'

interface FocusNextFile {
  list: RefObject<HTMLUListElement | null>
  /** Call it before the file at this place leaves the list. */
  focusAfter: (index: number) => void
}

/** Moves focus to the file that takes the place of the one that left, or else to the first. */
export function useFocusNextFile(length: number): FocusNextFile {
  const list = useRef<HTMLUListElement>(null)
  const left = useRef<number | null>(null)

  useLayoutEffect(() => {
    if (left.current === null) return
    const files = list.current?.children
    const next = files?.[left.current] ?? files?.[0]
    if (next instanceof HTMLElement) next.focus()
    left.current = null
  }, [length])

  return {
    list,
    focusAfter: (index) => {
      left.current = index
    },
  }
}
