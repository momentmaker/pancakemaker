import { useState, type ReactNode } from 'react'
import { Card } from './Card'
import { formatCurrency } from '@pancakemaker/ledger/format'
import { daysInMonth } from '@pancakemaker/ledger/month'
import { reportMonthName } from '../lib/reports'
import { intensityLevel } from '../lib/year'

export interface CalendarDay {
  amount: number
  count: number
  missingRates: boolean
}

const DAY_HEADERS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const levels = [
  'bg-bg-primary/75',
  'bg-neon-cyan/15',
  'bg-neon-cyan/25',
  'bg-neon-cyan/45',
  'bg-neon-cyan/75',
]

export function ActivityCalendar({
  month,
  throughDate,
  days,
  currency,
  footer,
}: {
  month: string
  throughDate: string
  days: ReadonlyMap<string, CalendarDay>
  currency: string
  footer?: ReactNode
}) {
  const [selection, setSelection] = useState<string | null>(null)
  const length = daysInMonth(month)
  const start = new Date(`${month}-01T12:00:00`).getDay()
  const last = month === throughDate.slice(0, 7) ? Number(throughDate.slice(8)) : length
  const activeDate =
    selection?.startsWith(month) && selection <= throughDate
      ? selection
      : `${month}-${String(last).padStart(2, '0')}`
  const selected = days.get(activeDate)
  const maximum = Math.max(
    0,
    ...[...days].filter(([date]) => date.startsWith(month)).map(([, day]) => day.amount),
  )
  const name = reportMonthName(month)

  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-mono text-sm font-semibold text-text-primary">{name} activity</h2>
        <div className="flex items-center gap-1 text-xs text-text-secondary" aria-hidden="true">
          Less{' '}
          {levels.map((level) => (
            <span key={level} className={`size-2.5 rounded-xs ${level}`} />
          ))}{' '}
          More
        </div>
      </div>
      <div className="mt-3 grid grid-cols-7 gap-1 text-center">
        {DAY_HEADERS.map((day) => (
          <span key={day} className="pb-1 font-mono text-[10px] text-text-secondary">
            {day}
          </span>
        ))}
        {Array.from({ length: start }, (_, i) => (
          <span key={`blank-${i}`} aria-hidden="true" />
        ))}
        {Array.from({ length }, (_, i) => {
          const date = `${month}-${String(i + 1).padStart(2, '0')}`
          const day = days.get(date)
          const level = intensityLevel(day?.amount ?? 0, maximum)
          const label = day?.count
            ? `${formatCurrency(day.amount, currency)} logged${day.missingRates ? ', some exchange rates missing' : ''}`
            : 'no expenses logged'
          return (
            <button
              key={date}
              type="button"
              disabled={date > throughDate}
              aria-pressed={activeDate === date}
              aria-label={`${name} ${i + 1}, ${date > throughDate ? 'upcoming' : label}`}
              onClick={() => setSelection(date)}
              className={`min-h-9 rounded font-mono text-xs hover:ring-1 hover:ring-neon-cyan aria-pressed:ring-1 aria-pressed:ring-neon-cyan disabled:bg-transparent disabled:text-text-muted disabled:ring-0 ${levels[level]} ${level === 4 ? 'text-bg-primary' : 'text-text-primary'}`}
            >
              {i + 1}
            </button>
          )
        })}
      </div>
      <p role="status" className="mt-3 text-xs text-text-secondary">
        <strong className="text-text-primary">
          {name} {Number(activeDate.slice(8))}
        </strong>{' '}
        ·{' '}
        {selected?.count
          ? `${formatCurrency(selected.amount, currency)} logged · ${selected.count} ${selected.count === 1 ? 'expense' : 'expenses'}${selected.missingRates ? ' · Exchange rates missing for some expenses' : ''}`
          : 'No expenses logged'}
      </p>
      {footer && <div className="mt-3 border-t border-border-dim pt-3">{footer}</div>}
    </Card>
  )
}
