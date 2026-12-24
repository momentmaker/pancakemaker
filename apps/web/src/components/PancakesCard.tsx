import { useEffect, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { localDateString } from '@pancakemaker/ledger/month'
import { useDatabase } from '../db/DatabaseContext'
import { getYearDailyTotals } from '../db/year'
import { useRoutePrefix } from '../demo/demo-context'
import { useAppState } from '../hooks/useAppState'
import { pancakesYear } from '../lib/closing-year'
import { hidePancakes, isPancakesHidden } from '../lib/year-notes'
import { FEWEST_EXPENSES } from '../lib/year-story/cards'
import { useSync } from '../sync/SyncContext'
import { Button } from './Button'
import { Card } from './Card'

function useHasStory(year: string, today: string): boolean {
  const db = useDatabase()
  const { personalRouteId, businessRouteId } = useAppState()
  const { dataVersion } = useSync()
  const [hasStory, setHasStory] = useState(false)

  useEffect(() => {
    let active = true
    const through = year === today.slice(0, 4) ? today : undefined
    getYearDailyTotals(db, personalRouteId, businessRouteId, year, through)
      .then((days) => {
        const expenses = days.reduce((sum, { count }) => sum + count, 0)
        if (active) setHasStory(expenses >= FEWEST_EXPENSES)
      })
      .catch((error: unknown) => console.error('Couldn’t count the expenses of the year', error))
    return () => {
      active = false
    }
  }, [db, personalRouteId, businessRouteId, year, today, dataVersion])
  return hasStory
}

function YearCard({ year, today }: { year: string; today: string }): ReactNode {
  const { userId } = useAppState()
  const hasStory = useHasStory(year, today)
  const [isHidden, setIsHidden] = useState(() => isPancakesHidden(userId, year))
  if (isHidden || !hasStory) return null

  function hide(): void {
    hidePancakes(userId, year)
    setIsHidden(true)
  }

  return (
    <Card className="mt-4">
      <div className="flex items-center justify-between gap-3 text-sm">
        <Link
          to={`/year/${year}/pancakes`}
          className="min-w-0 flex-1 hover:text-neon-cyan"
          data-fhint
        >
          Your {year} in pancakes is ready
        </Link>
        <Button variant="ghost" aria-label={`Hide ${year} in pancakes`} onClick={hide}>
          Hide
        </Button>
      </div>
    </Card>
  )
}

/** Leads to the look back at a year, from the middle of December to the end of January. */
export function PancakesCard({ today = localDateString() }: { today?: string }): ReactNode {
  const isDemo = useRoutePrefix() !== ''
  const year = pancakesYear(today)
  return isDemo || !year ? null : <YearCard key={year} year={year} today={today} />
}
