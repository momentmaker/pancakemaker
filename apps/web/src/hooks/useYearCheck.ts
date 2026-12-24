import { useEffect, useMemo, useState } from 'react'
import { getTaxExpenses, type TaxExpense } from '@pancakemaker/ledger/tax-expenses'
import { useDatabase } from '../db/DatabaseContext'
import { checkYear, type YearCheck } from '../lib/year-check'
import { useSync } from '../sync/SyncContext'
import { useAppState } from './useAppState'
import { useExchangeRates } from './useExchangeRates'
import { useReceipts } from './useReceipts'

interface CheckedYear {
  /** What belongs in the Tax Pack of the year, oldest first. */
  expenses: TaxExpense[]
  check: YearCheck
}

type YearCheckState = { name: 'loading' } | { name: 'failed' } | ({ name: 'ready' } & CheckedYear)

/** What is left to do for a year, again whenever something changes. */
export function useYearCheck(year: string): YearCheckState {
  const db = useDatabase()
  const { userId, baseCurrency } = useAppState()
  const { dataVersion } = useSync()
  const { convert, canConvert, loading } = useExchangeRates(baseCurrency)
  const waiting = useReceipts()?.waiting
  const [loaded, setLoaded] = useState<{ year: string; expenses: TaxExpense[] } | null>(null)
  const [failedYear, setFailedYear] = useState<string | null>(null)

  useEffect(() => {
    let active = true
    setFailedYear(null)
    getTaxExpenses(db, userId, { from: `${year}-01-01`, to: `${year}-12-31` })
      .then((expenses) => {
        if (active) setLoaded({ year, expenses })
      })
      .catch((error: unknown) => {
        console.error('Couldn’t load the year', error)
        if (active) setFailedYear(year)
      })
    return () => {
      active = false
    }
  }, [db, userId, year, dataVersion])

  return useMemo(() => {
    if (failedYear === year) return { name: 'failed' }
    if (loaded?.year !== year) return { name: 'loading' }
    const uploading = new Set((waiting ?? []).flatMap(({ expenseKey }) => expenseKey ?? []))
    const check = checkYear(loaded.expenses, { convert, canConvert, uploading })
    return {
      name: 'ready',
      expenses: loaded.expenses,
      // Rates that are only still loading aren't missing.
      check: loading ? { ...check, withoutRate: [] } : check,
    }
  }, [loaded, failedYear, year, waiting, convert, canConvert, loading])
}
