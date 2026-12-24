import { useState, type ReactNode, type RefObject } from 'react'
import { useFocusItem } from './useFocusItem'

interface FirstItems<T> {
  shown: T[]
  /** For the list. Its items need tabIndex={-1}. */
  list: RefObject<HTMLUListElement | null>
  showAll: ReactNode
}

/** Shows the first items of a long list, and a button for all of them. */
export function useFirstItems<T>(items: T[], count: number): FirstItems<T> {
  const [isAll, setIsAll] = useState(false)
  const shown = isAll ? items : items.slice(0, count)
  const { list, focusItem } = useFocusItem(shown.length)
  const showAll = shown.length < items.length && (
    <button
      type="button"
      onClick={() => {
        focusItem(count)
        setIsAll(true)
      }}
      className="min-h-11 font-mono text-xs font-medium text-neon-cyan hover:underline"
    >
      Show all {items.length}
    </button>
  )
  return { shown, list, showAll }
}
