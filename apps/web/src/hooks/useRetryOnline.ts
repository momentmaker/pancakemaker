import { useEffect, useState } from 'react'

/** Goes up when the connection returns while something still needs it. */
export function useRetryOnline(isNeeded: boolean): number {
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    if (!isNeeded) return
    const retry = (): void => setAttempt((count) => count + 1)
    window.addEventListener('online', retry)
    return () => window.removeEventListener('online', retry)
  }, [isNeeded])

  return attempt
}
