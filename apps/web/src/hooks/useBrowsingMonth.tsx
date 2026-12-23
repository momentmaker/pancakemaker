import { createContext, useContext, useEffect, useState, type ReactNode } from 'react'
import { useLocation, useSearchParams } from 'react-router-dom'
import { currentMonth, isMonth } from '@pancakemaker/ledger/month'

const BrowsingMonthContext = createContext<{
  month: string
  rememberMonth: (month: string) => void
} | null>(null)

export function BrowsingMonthProvider({
  children,
  storageKey,
}: {
  children: ReactNode
  storageKey?: string
}) {
  const [month, rememberMonth] = useState(() => {
    if (storageKey) {
      try {
        const stored = sessionStorage.getItem(storageKey)
        if (isMonth(stored)) return stored
      } catch {
        // The shared React state still works when browser storage is unavailable.
      }
    }
    return currentMonth()
  })

  useEffect(() => {
    if (!storageKey) return
    try {
      sessionStorage.setItem(storageKey, month)
    } catch {
      // Month changes remain available for the life of this provider.
    }
  }, [month, storageKey])
  return (
    <BrowsingMonthContext.Provider value={{ month, rememberMonth }}>
      {children}
    </BrowsingMonthContext.Provider>
  )
}

export function useBrowsingMonth(year?: string) {
  const browsing = useContext(BrowsingMonthContext)
  if (!browsing) throw new Error('A browsing month requires BrowsingMonthProvider.')
  const [params, setParams] = useSearchParams()
  const location = useLocation()
  const urlMonth = params.get('month')
  const stateMonth = (location.state as { month?: unknown } | null)?.month
  // Recent-expense shortcuts already pass a month in router state. A shareable
  // URL takes precedence, then fall back to the last month on the dashboard.
  const selection = isMonth(urlMonth) ? urlMonth : isMonth(stateMonth) ? stateMonth : browsing.month
  const month = year ? `${year}-${selection.slice(5)}` : selection
  const { rememberMonth } = browsing

  useEffect(() => rememberMonth(month), [month, rememberMonth])

  function setMonth(next: string) {
    if (!isMonth(next) || next === month) return
    const nextParams = new URLSearchParams(params)
    nextParams.set('month', next)
    rememberMonth(next)
    setParams(nextParams, { replace: true, state: location.state, preventScrollReset: true })
  }

  return { month, setMonth }
}
