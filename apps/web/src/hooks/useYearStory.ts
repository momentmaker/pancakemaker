import { useEffect, useMemo, useState } from 'react'
import { localDateString } from '@pancakemaker/ledger/month'
import { useDatabase } from '../db/DatabaseContext'
import { getRunningSeries } from '../db/renewals'
import { getExpenseYears, getYearExpenses } from '../db/year'
import { reportRouteIds, type ReportScope } from '../lib/reports'
import { yearDateAtCutoff } from '../lib/year'
import { tellYear, type StoryCard, type YearStoryInput } from '../lib/year-story/cards'
import { useSync } from '../sync/SyncContext'
import { useAppState } from './useAppState'
import { useExchangeRates } from './useExchangeRates'

type YearStory = { name: 'loading' } | { name: 'failed' } | { name: 'ready'; cards: StoryCard[] }

type LoadedYear = Omit<YearStoryInput, 'convert' | 'canConvert'>

/** The cards of a year. They change when an expense does. Give it a new key for another year. */
export function useYearStory(year: string, scope: ReportScope): YearStory {
  const db = useDatabase()
  const { personalRouteId, businessRouteId, baseCurrency } = useAppState()
  const { dataVersion } = useSync()
  const { convert, canConvert } = useExchangeRates(baseCurrency)
  const [firstRoute, secondRoute] = reportRouteIds(scope, personalRouteId, businessRouteId)
  const today = localDateString()
  const through = year === today.slice(0, 4) ? today : null
  const [loaded, setLoaded] = useState<LoadedYear | null>(null)
  const [hasFailed, setHasFailed] = useState(false)

  useEffect(() => {
    let active = true
    const expensesOf = (of: string): ReturnType<typeof getYearExpenses> =>
      getYearExpenses(
        db,
        firstRoute,
        secondRoute,
        of,
        yearDateAtCutoff(of, through ?? `${year}-12-31`),
      )
    async function load(): Promise<LoadedYear> {
      const years = await getExpenseYears(db, firstRoute, secondRoute)
      const yearBefore = years.find((value) => value < year)
      return {
        year,
        through,
        expenses: await expensesOf(year),
        before: yearBefore ? { year: yearBefore, expenses: await expensesOf(yearBefore) } : null,
        series: await getRunningSeries(db, [firstRoute, secondRoute]),
      }
    }
    load()
      .then((story) => {
        if (!active) return
        setLoaded(story)
        setHasFailed(false)
      })
      .catch((error: unknown) => {
        console.error('Couldn’t load the year', error)
        if (active) setHasFailed(true)
      })
    return () => {
      active = false
    }
  }, [db, firstRoute, secondRoute, year, through, dataVersion])

  return useMemo(() => {
    if (hasFailed) return { name: 'failed' }
    if (!loaded) return { name: 'loading' }
    return { name: 'ready', cards: tellYear({ ...loaded, convert, canConvert }) }
  }, [loaded, hasFailed, convert, canConvert])
}
