import { useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { localDateString } from '@pancakemaker/ledger/month'
import { useRoutePrefix } from '../demo/demo-context'
import { useAppState } from '../hooks/useAppState'
import { useReceipts } from '../hooks/useReceipts'
import { useReceiptsToReview } from '../hooks/useUnlinkedReceipts'
import { useYearCheck } from '../hooks/useYearCheck'
import { closingYear } from '../lib/closing-year'
import { getMadePack } from '../lib/made-packs'
import { countStepsLeft } from '../lib/year-check'
import { Button } from './Button'
import { Card } from './Card'

const hiddenKey = (userId: string, year: string): string =>
  `pancakemaker_close_year_hidden:${userId}:${year}`

function YearCard({ year }: { year: string }): ReactNode {
  const { userId } = useAppState()
  const state = useYearCheck(year)
  const canCheckReceipts = useReceipts()?.signedIn === true
  const toReview = useReceiptsToReview()
  const [isHidden, setIsHidden] = useState(
    () => localStorage.getItem(hiddenKey(userId, year)) !== null,
  )
  if (isHidden || state.name !== 'ready' || state.expenses.length === 0) return null
  const left = countStepsLeft(state.check, canCheckReceipts ? toReview : null)
  if (left === 0 && getMadePack(userId, year)) return null

  function hide(): void {
    localStorage.setItem(hiddenKey(userId, year), '1')
    setIsHidden(true)
  }

  return (
    <Card className="mt-4">
      <div className="flex items-center justify-between gap-3 text-sm">
        <Link to={`/year/${year}/close`} className="min-w-0 flex-1 hover:text-neon-cyan" data-fhint>
          Close {year}:{' '}
          {left === 0 ? 'make the Tax Pack' : `${left} ${left === 1 ? 'step' : 'steps'} left`}
        </Link>
        <Button variant="ghost" aria-label={`Hide closing ${year}`} onClick={hide}>
          Hide
        </Button>
      </div>
    </Card>
  )
}

/** Leads to closing the year, from the middle of December to the middle of April. */
export function CloseYearCard({ today = localDateString() }: { today?: string }): ReactNode {
  const isDemo = useRoutePrefix() !== ''
  const year = closingYear(today)
  return isDemo || !year ? null : <YearCard key={year} year={year} />
}
