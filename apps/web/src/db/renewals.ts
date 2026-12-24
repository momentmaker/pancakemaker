import type { Database } from '@pancakemaker/ledger/interface'
import { addDays } from '@pancakemaker/ledger/month'
import type { ExpenseRow } from '@pancakemaker/ledger/queries'
import { calculateMissingDates, recurrenceDayOf } from '@pancakemaker/ledger/recurring-generator'

const PRICE_CHANGE_LOOKBACK_DAYS = 120
const RECENTLY_ENDED_DAYS = 90
const DAY_MS = 24 * 60 * 60 * 1000

export interface PriceChange {
  from: number
  to: number
  since: string
}

export interface UpcomingCharge {
  seriesId: string
  name: string
  categoryName: string
  categoryColor: string
  panelId: string
  routeType: 'personal' | 'business'
  recurrenceType: 'monthly' | 'annual'
  nextDate: string
  daysUntil: number
  amount: number
  currency: string
  priceChange: PriceChange | null
  chargesInWindow: number
  totalInWindow: number
}

export interface EndedSeries {
  seriesId: string
  name: string
  panelId: string
  routeType: 'personal' | 'business'
  endDate: string
  amount: number
  currency: string
}

export interface RenewalRadar {
  upcoming: UpcomingCharge[]
  ended: EndedSeries[]
}

interface SeriesRow extends ExpenseRow {
  panel_recurrence_type: 'monthly' | 'annual'
  route_type: 'personal' | 'business'
  category_name: string
  category_color: string
}

function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(to + 'T00:00:00Z') - Date.parse(from + 'T00:00:00Z')) / DAY_MS)
}

function latestPriceChange(occurrences: ExpenseRow[], today: string): PriceChange | null {
  const latest = occurrences[occurrences.length - 1]
  for (let i = occurrences.length - 2; i >= 0; i--) {
    if (occurrences[i].amount === latest.amount) continue
    const since = occurrences[i + 1].date
    if (daysBetween(since, today) > PRICE_CHANGE_LOOKBACK_DAYS) return null
    return { from: occurrences[i].amount, to: latest.amount, since }
  }
  return null
}

function projectSeries(
  series: SeriesRow,
  copies: ExpenseRow[],
  today: string,
  horizonDays: number,
): UpcomingCharge | null {
  const endDate = series.recurrence_end_date
  const horizonEnd = addDays(today, horizonDays)
  const lastGenerated = copies.length > 0 ? copies[copies.length - 1].date : null

  const charges = calculateMissingDates(
    series.panel_recurrence_type,
    recurrenceDayOf(series),
    series.date,
    lastGenerated,
    horizonEnd,
  ).filter((d) => d > today && (endDate === null || d <= endDate))
  if (charges.length === 0) return null

  const occurrences = liveCharges({ series, copies })
  const latest = occurrences[occurrences.length - 1]

  return {
    seriesId: series.id,
    name: series.description || series.category_name,
    categoryName: series.category_name,
    categoryColor: series.category_color,
    panelId: series.panel_id,
    routeType: series.route_type,
    recurrenceType: series.panel_recurrence_type,
    nextDate: charges[0],
    daysUntil: daysBetween(today, charges[0]),
    amount: latest.amount,
    currency: latest.currency,
    priceChange: latestPriceChange(occurrences, today),
    chargesInWindow: charges.length,
    totalInWindow: latest.amount * charges.length,
  }
}

interface SeriesWithCopies {
  series: SeriesRow
  copies: ExpenseRow[] // by date, with the removed ones
}

async function readSeries(db: Database): Promise<SeriesWithCopies[]> {
  const seriesRows = await db.query<SeriesRow>(
    `SELECT e.*, p.recurrence_type AS panel_recurrence_type, r.type AS route_type,
            c.name AS category_name, c.color AS category_color
     FROM expenses e
     JOIN panels p ON e.panel_id = p.id
     JOIN routes r ON p.route_id = r.id
     JOIN categories c ON e.category_id = c.id
     WHERE p.recurrence_type IS NOT NULL
       AND e.source_expense_id IS NULL
       AND e.deleted_at IS NULL`,
  )
  const all: SeriesWithCopies[] = []
  for (const series of seriesRows) {
    const copies = await db.query<ExpenseRow>(
      'SELECT * FROM expenses WHERE source_expense_id = ? ORDER BY date',
      [series.id],
    )
    all.push({ series, copies })
  }
  return all
}

const liveCharges = ({ series, copies }: SeriesWithCopies): ExpenseRow[] =>
  [series, ...copies.filter((c) => c.deleted_at === null)].sort((a, b) =>
    a.date.localeCompare(b.date),
  )

export async function getRenewalRadar(
  db: Database,
  today: string,
  horizonDays: number,
): Promise<RenewalRadar> {
  const upcoming: UpcomingCharge[] = []
  const ended: EndedSeries[] = []

  for (const { series, copies } of await readSeries(db)) {
    const endDate = series.recurrence_end_date
    if (endDate !== null && endDate < today) {
      if (daysBetween(endDate, today) <= RECENTLY_ENDED_DAYS) {
        const live = [series, ...copies.filter((c) => c.deleted_at === null)]
        const last = live.reduce((a, b) => (b.date > a.date ? b : a))
        ended.push({
          seriesId: series.id,
          name: series.description || series.category_name,
          panelId: series.panel_id,
          routeType: series.route_type,
          endDate,
          amount: last.amount,
          currency: last.currency,
        })
      }
      continue
    }
    const charge = projectSeries(series, copies, today, horizonDays)
    if (charge) upcoming.push(charge)
  }

  upcoming.sort((a, b) => a.nextDate.localeCompare(b.nextDate) || a.name.localeCompare(b.name))
  ended.sort((a, b) => b.endDate.localeCompare(a.endDate))
  return { upcoming, ended }
}

/** A recurring charge that costs something else at the end of a year than before it. */
export interface YearPriceChange {
  seriesId: string
  name: string
  panelId: string
  routeType: 'personal' | 'business'
  recurrenceType: 'monthly' | 'annual'
  currency: string
  from: number
  to: number
  since: string
  perYear: number
}

/** What a running series costs in a year, at its latest price. */
export interface YearCharges {
  seriesId: string
  name: string
  panelId: string
  routeType: 'personal' | 'business'
  recurrenceType: 'monthly' | 'annual'
  currency: string
  charges: number
  total: number
}

const describeSeries = (series: SeriesRow) => ({
  seriesId: series.id,
  name: series.description || series.category_name,
  panelId: series.panel_id,
  routeType: series.route_type,
  recurrenceType: series.panel_recurrence_type,
})

function priceChangeIn(year: string, charges: ExpenseRow[]): PriceChange | null {
  const inYear = charges.filter(({ date }) => date.startsWith(year))
  const before = charges.filter(({ date }) => date < year).at(-1) ?? inYear[0]
  const last = inYear.at(-1)
  if (!last || last.amount === before.amount) return null
  const lastOther = charges
    .map(({ date, amount }) => date <= last.date && amount !== last.amount)
    .lastIndexOf(true)
  return { from: before.amount, to: last.amount, since: charges[lastOther + 1].date }
}

async function readSeriesOf(db: Database, routeIds: string[]): Promise<SeriesWithCopies[]> {
  const rows = await db.query<{ id: string }>(
    'SELECT id FROM panels WHERE route_id IN (SELECT value FROM json_each(?))',
    [JSON.stringify(routeIds)],
  )
  const panels = new Set(rows.map(({ id }) => id))
  return (await readSeries(db)).filter(({ series }) => panels.has(series.panel_id))
}

/** The series that no one stopped, with the date of their first charge. */
export async function getRunningSeries(
  db: Database,
  routeIds: [string, string],
): Promise<{ name: string; since: string }[]> {
  return (await readSeriesOf(db, routeIds))
    .filter(({ series }) => series.recurrence_end_date === null)
    .map(({ series }) => ({ name: describeSeries(series).name, since: series.date }))
}

/** Stopped series are left out. */
export async function getYearPriceChanges(
  db: Database,
  routeIds: [string, string],
  year: string,
): Promise<YearPriceChange[]> {
  const changes: YearPriceChange[] = []
  for (const read of await readSeriesOf(db, routeIds)) {
    const { series } = read
    const change = series.recurrence_end_date === null && priceChangeIn(year, liveCharges(read))
    if (!change) continue
    const timesPerYear = series.panel_recurrence_type === 'monthly' ? 12 : 1
    changes.push({
      ...describeSeries(series),
      currency: series.currency,
      ...change,
      perYear: (change.to - change.from) * timesPerYear,
    })
  }
  return changes
}

/** What each running series still charges in a year. */
export async function getChargesOfYear(
  db: Database,
  routeIds: [string, string],
  year: string,
): Promise<YearCharges[]> {
  const all: YearCharges[] = []
  for (const read of await readSeriesOf(db, routeIds)) {
    const { series, copies } = read
    const endDate = series.recurrence_end_date
    const charges = calculateMissingDates(
      series.panel_recurrence_type,
      recurrenceDayOf(series),
      series.date,
      copies.at(-1)?.date ?? null,
      `${year}-12-31`,
    ).filter(
      (date) =>
        date !== series.date && date.startsWith(year) && (endDate === null || date <= endDate),
    ).length
    if (charges === 0) continue
    const { amount, currency } = liveCharges(read).at(-1)!
    all.push({ ...describeSeries(series), currency, charges, total: amount * charges })
  }
  return all
}

export const COMING_UP_DAYS = 30
export const ANNUAL_WARNING_DAYS = 60
const COMING_UP_LIMIT = 5

export function selectComingUp(upcoming: readonly UpcomingCharge[]): UpcomingCharge[] {
  return upcoming
    .filter(
      (c) =>
        c.daysUntil <= COMING_UP_DAYS ||
        (c.recurrenceType === 'annual' && c.daysUntil <= ANNUAL_WARNING_DAYS),
    )
    .slice(0, COMING_UP_LIMIT)
}
