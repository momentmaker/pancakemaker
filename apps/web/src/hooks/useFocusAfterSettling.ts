import { useLayoutEffect, useRef, type RefObject } from 'react'
import { focusHeadingIfLost } from '../lib/focus'

/**
 * Moves focus to the item that takes the place of a settled one, once it has left the list, or to
 * the heading of the page when none is left.
 */
export function useFocusAfterSettling(
  list: RefObject<HTMLUListElement | null>,
  items: readonly unknown[],
): (index: number) => void {
  const next = useRef<{ index: number; length: number } | null>(null)

  useLayoutEffect(() => {
    if (!next.current || items.length >= next.current.length) return
    const children = list.current?.children ?? []
    const item = children[Math.min(next.current.index, children.length - 1)]
    next.current = null
    if (item instanceof HTMLElement) item.focus()
    else focusHeadingIfLost()
  }, [items, list])

  return (index) => {
    next.current = { index, length: items.length }
  }
}
