import { addDays } from '@pancakemaker/ledger/month'
import { withTimeout } from '../with-timeout'

const TIMEOUT_MS = 15_000
// Longer than any run of holidays. A currency without rates for longer has none anymore.
const MAX_AGE_DAYS = 10

/** The units of each currency in 1 home unit, newest day first. Only working days have rates. */
export type DailyRates = [date: string, rates: Record<string, number>][]

export interface DayRate {
  rate: number
  date: string
}

/** Null when the service doesn't answer. */
export async function getDailyRates(
  home: string,
  expenses: { currency: string; date: string }[],
  today: string,
  signal: AbortSignal,
): Promise<DailyRates | null> {
  const others = expenses.filter(({ currency }) => currency !== home)
  if (others.length === 0) return []
  const dates = others.map(({ date }) => date).sort()
  const first = addDays(dates[0] < today ? dates[0] : today, -MAX_AGE_DAYS)
  const symbols = [...new Set(others.map(({ currency }) => currency))].sort().join(',')
  const url = `https://api.frankfurter.dev/v1/${first}..${dates[dates.length - 1]}?base=${home}&symbols=${symbols}`
  try {
    return await withTimeout(signal, TIMEOUT_MS, async (timed) => {
      const res = await fetch(url, { signal: timed })
      if (res.status === 404) return []
      if (!res.ok) return null
      const { rates } = (await res.json()) as { rates: Record<string, Record<string, number>> }
      return Object.entries(rates).sort(([a], [b]) => b.localeCompare(a))
    })
  } catch {
    return null
  }
}

export function findRate(
  rates: DailyRates,
  currency: string,
  date: string,
  today: string,
): DayRate | null {
  const oldest = addDays(date < today ? date : today, -MAX_AGE_DAYS)
  const day = rates.find(
    ([rateDate, onDay]) => rateDate <= date && rateDate >= oldest && onDay[currency] > 0,
  )
  return day ? { rate: day[1][currency], date: day[0] } : null
}
