import { useEffect } from 'react'

/** Loads at first, and again whenever the page becomes visible or the browser comes back online. */
export function useLoadOnReturn(load: () => Promise<void>): void {
  useEffect(() => {
    const reload = (): void => void load()
    const reloadWhenVisible = (): void => {
      if (document.visibilityState === 'visible') reload()
    }
    reload()
    document.addEventListener('visibilitychange', reloadWhenVisible)
    window.addEventListener('online', reload)
    return () => {
      document.removeEventListener('visibilitychange', reloadWhenVisible)
      window.removeEventListener('online', reload)
    }
  }, [load])
}
