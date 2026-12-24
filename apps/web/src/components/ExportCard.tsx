import { useEffect, useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { localDateString } from '@pancakemaker/ledger/month'
import { useDatabase } from '../db/DatabaseContext'
import { useAppState } from '../hooks/useAppState'
import { useTaxPack } from '../hooks/useTaxPack'
import { yearToClose } from '../lib/closing-year'
import { exportData } from '../lib/export'
import { Card } from './Card'
import { Button } from './Button'
import { TaxPackStatus } from './TaxPackStatus'

type ExportFormat = 'csv' | 'json'

const TAX_PACK_ID = 'tax-pack'

function yearRange(year: number): { from: string; to: string } {
  return { from: `${year}-01-01`, to: `${year}-12-31` }
}

export function ExportCard() {
  const db = useDatabase()
  const { userId } = useAppState()
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [exporting, setExporting] = useState(false)
  const thisYear = new Date().getFullYear()
  const range = { ...(from && { from }), ...(to && { to }) }
  const taxPack = useTaxPack()
  const year = yearToClose(localDateString())
  const location = useLocation()

  useEffect(() => {
    if (location.hash !== `#${TAX_PACK_ID}`) return
    const button = document.getElementById(TAX_PACK_ID)
    button?.scrollIntoView({ block: 'center' })
    button?.focus({ preventScroll: true })
  }, [location.hash, location.key])

  const setRange = (next: { from: string; to: string }) => {
    taxPack.cancel()
    setFrom(next.from)
    setTo(next.to)
  }

  const handleExport = async (format: ExportFormat): Promise<void> => {
    setExporting(true)
    try {
      await exportData(db, userId, format, range)
    } catch (err) {
      console.error(`Export (${format}) failed`, err)
    } finally {
      setExporting(false)
    }
  }

  const dateInput =
    'rounded-md border border-border-dim bg-bg-primary px-2 py-1 font-mono text-xs text-text-primary focus:border-neon-cyan focus:outline-none'

  return (
    <Card className="mt-4">
      <h2 className="font-mono text-sm font-semibold text-text-secondary">Export Data</h2>
      <p className="mt-1 text-xs text-text-muted">
        Download all your expenses, or a date range. The Tax Pack is a ZIP for your accountant or an
        AI. It holds your Business expenses, Personal ones tagged +deductible, their receipts and
        the totals.
      </p>

      <div className="mt-3 flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1 text-[10px] text-text-muted">
          From
          <input
            type="date"
            aria-label="From"
            value={from}
            onChange={(e) => setRange({ from: e.target.value, to })}
            className={dateInput}
          />
        </label>
        <label className="flex flex-col gap-1 text-[10px] text-text-muted">
          To
          <input
            type="date"
            aria-label="To"
            value={to}
            onChange={(e) => setRange({ from, to: e.target.value })}
            className={dateInput}
          />
        </label>
        <button
          type="button"
          onClick={() => setRange(yearRange(thisYear))}
          className="rounded px-2 py-1 font-mono text-xs text-text-muted transition-colors hover:text-neon-cyan"
        >
          This year
        </button>
        <button
          type="button"
          onClick={() => setRange(yearRange(thisYear - 1))}
          className="rounded px-2 py-1 font-mono text-xs text-text-muted transition-colors hover:text-neon-cyan"
        >
          Last year
        </button>
        {(from || to) && (
          <button
            type="button"
            onClick={() => setRange({ from: '', to: '' })}
            className="rounded px-2 py-1 font-mono text-xs text-text-muted transition-colors hover:text-neon-cyan"
          >
            All time
          </button>
        )}
      </div>

      <div className="mt-3 flex flex-wrap gap-2">
        <Button
          variant="secondary"
          data-fhint
          onClick={() => handleExport('csv')}
          disabled={exporting}
        >
          Download CSV
        </Button>
        <Button
          variant="secondary"
          data-fhint
          onClick={() => handleExport('json')}
          disabled={exporting}
        >
          Download JSON
        </Button>
        <Button
          id={TAX_PACK_ID}
          variant="secondary"
          data-fhint
          onClick={() => taxPack.start(range)}
        >
          Tax Pack
        </Button>
      </div>
      <TaxPackStatus taxPack={taxPack} />
      <Link
        to={`/year/${year}/close`}
        className="mt-3 inline-flex min-h-8 items-center text-xs text-neon-cyan hover:underline"
      >
        See what is left to do for {year} →
      </Link>
    </Card>
  )
}
