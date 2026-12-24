import { useEffect, useState, type ReactNode } from 'react'
import { Link, Navigate, useParams } from 'react-router-dom'
import { isMonth, localDateString } from '@pancakemaker/ledger/month'
import {
  DuplicatesStep,
  ExpenseListStep,
  MissingReceiptsStep,
  TrayStep,
} from '../components/CloseYearSteps'
import { useDatabase } from '../db/DatabaseContext'
import { getChargesOfYear } from '../db/renewals'
import { useAppState } from '../hooks/useAppState'
import { useReceipts } from '../hooks/useReceipts'
import { useUnlinkedReceipts, withoutStored } from '../hooks/useUnlinkedReceipts'
import { useYearCheck } from '../hooks/useYearCheck'
import { useSync } from '../sync/SyncContext'

const countOf = (count: number, noun: string): string => `${count} ${noun}${count === 1 ? '' : 's'}`

/** How many Business charges the app will still add this year. */
function useChargesToCome(year: string, isRunning: boolean): number {
  const db = useDatabase()
  const { businessRouteId } = useAppState()
  const { dataVersion } = useSync()
  const [count, setCount] = useState(0)

  useEffect(() => {
    if (!isRunning) return
    let active = true
    getChargesOfYear(db, [businessRouteId, businessRouteId], year)
      .then((series) => {
        if (active) setCount(series.reduce((total, { charges }) => total + charges, 0))
      })
      .catch((error: unknown) => console.error('Couldn’t count the charges to come', error))
    return () => {
      active = false
    }
  }, [db, businessRouteId, year, isRunning, dataVersion])
  return isRunning ? count : 0
}

function CloseYearPage({ year, isRunning }: { year: string; isRunning: boolean }): ReactNode {
  const state = useYearCheck(year)
  const toCome = useChargesToCome(year, isRunning)
  const receipts = useReceipts()
  const tray = useUnlinkedReceipts()
  const canCheckReceipts = receipts?.signedIn === true
  const trayCount =
    tray.length +
    withoutStored(receipts?.waiting ?? [], tray).filter(({ expenseKey }) => expenseKey === null)
      .length

  function content(): ReactNode {
    if (state.name === 'failed') {
      return (
        <p role="alert" className="text-sm text-red-400">
          Couldn’t load this year. Try again later.
        </p>
      )
    }
    if (state.name === 'loading') {
      return (
        <p role="status" className="text-sm text-text-secondary">
          Loading {year}…
        </p>
      )
    }
    const { expenses, check } = state
    if (expenses.length === 0) {
      return (
        <p className="text-sm text-text-secondary">
          No Business expenses in {year}, and no Personal ones tagged +deductible.
        </p>
      )
    }
    const left = [
      canCheckReceipts ? trayCount : 0,
      canCheckReceipts ? check.withoutReceipt.length : 0,
      check.duplicates.length,
      check.unnamed.length,
      check.withoutRate.length,
    ].filter((count) => count > 0).length
    return (
      <>
        <p className="font-mono text-sm text-text-primary">
          {countOf(expenses.length, 'expense')},{' '}
          {left === 0 ? 'nothing left to do' : `${countOf(left, 'step')} left`}
        </p>
        {isRunning && (
          <p className="text-sm text-text-secondary">
            {year} isn’t over yet.
            {toCome > 0 &&
              ` ${countOf(toCome, 'recurring charge')} ${toCome === 1 ? 'is' : 'are'} still to come.`}
          </p>
        )}
        {canCheckReceipts ? (
          <>
            <TrayStep count={trayCount} />
            <MissingReceiptsStep expenses={check.withoutReceipt} />
          </>
        ) : (
          <p className="text-sm text-text-secondary">
            {receipts
              ? 'Sign in under Cloud Sync to check your receipts too.'
              : 'This server doesn’t store receipts, so missing ones aren’t checked.'}
          </p>
        )}
        <DuplicatesStep duplicates={check.duplicates} />
        <ExpenseListStep
          title="Expenses without a name"
          expenses={check.unnamed}
          whatToDo="Open one to say what it was for."
          whenDone="Every expense has a name."
        />
        {check.withoutRate.length > 0 && (
          <ExpenseListStep
            title="Missing exchange rates"
            expenses={check.withoutRate}
            whatToDo="There is no rate for these currencies, so the Tax Pack adds them up apart."
            whenDone=""
          />
        )}
      </>
    )
  }

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <header className="space-y-2">
        <Link
          to={`/year/${year}`}
          className="inline-flex min-h-8 items-center text-sm text-text-secondary hover:text-neon-cyan"
        >
          ← Yearly review
        </Link>
        <h1 className="font-mono text-2xl font-bold text-neon-cyan">Close {year}</h1>
        <p className="text-sm text-text-secondary">
          What is left before your taxes, for all Business expenses and the Personal ones tagged
          +deductible.
        </p>
      </header>
      {content()}
    </div>
  )
}

export function CloseYear(): ReactNode {
  const { year = '' } = useParams<{ year: string }>()
  const thisYear = localDateString().slice(0, 4)
  if (!isMonth(`${year}-01`) || year > thisYear) {
    return <Navigate to={`/year/${thisYear}/close`} replace />
  }
  return <CloseYearPage key={year} year={year} isRunning={year === thisYear} />
}
