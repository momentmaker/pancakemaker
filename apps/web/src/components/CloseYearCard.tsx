import { useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { localDateString } from '@pancakemaker/ledger/month'
import { useRoutePrefix } from '../demo/demo-context'
import { useAppState } from '../hooks/useAppState'
import { useReceiptStorage } from '../hooks/useReceipts'
import { useReceiptsToReview } from '../hooks/useUnlinkedReceipts'
import { useYearCheck } from '../hooks/useYearCheck'
import { closingYear } from '../lib/closing-year'
import { countChanges, getMadePack, hideClosing, isClosingHidden } from '../lib/year-notes'
import { countStepsLeft } from '../lib/year-check'
import { Button } from './Button'
import { Card } from './Card'

function YearCard({ year }: { year: string }): ReactNode {
  const { userId } = useAppState()
  const state = useYearCheck(year)
  const canCheckReceipts = ['yes', 'unknown'].includes(useReceiptStorage())
  const toReview = useReceiptsToReview()
  const [isHidden, setIsHidden] = useState(() => isClosingHidden(userId, year))
  if (isHidden || state.name !== 'ready' || state.expenses.length === 0) return null
  const left = countStepsLeft(state.check, canCheckReceipts ? toReview : null)
  const made = getMadePack(userId, year)
  if (left === 0 && made && countChanges(made, state.expenses) === 0) return null
  const whatIsLeft = made ? 'the Tax Pack is out of date' : 'make the Tax Pack'

  function hide(): void {
    hideClosing(userId, year)
    setIsHidden(true)
  }

  return (
    <Card className="mt-4">
      <div className="flex items-center justify-between gap-3 text-sm">
        <Link to={`/year/${year}/close`} className="min-w-0 flex-1 hover:text-neon-cyan" data-fhint>
          Close {year}: {left === 0 ? whatIsLeft : `${left} ${left === 1 ? 'step' : 'steps'} left`}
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
