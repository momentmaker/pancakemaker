import { addMonths, currentMonth, daysInMonth } from '@pancakemaker/ledger/month'

export const REPORT_SCOPES = ['all', 'personal', 'business'] as const
export type ReportScope = (typeof REPORT_SCOPES)[number]
export type ReportPeriod = 'month' | 'year'

export function reportScope(value: string | null): ReportScope {
  return value === 'personal' || value === 'business' ? value : 'all'
}

export function reportRouteIds(
  scope: ReportScope,
  personal: string,
  business: string,
): [string, string] {
  return [scope === 'business' ? business : personal, scope === 'personal' ? personal : business]
}

export function reportPath(
  prefix: string,
  period: ReportPeriod,
  month: string,
  scope: ReportScope = 'all',
): string {
  const params = new URLSearchParams({ month })
  if (scope !== 'all') params.set('scope', scope)
  return `${prefix}${period === 'year' ? `/year/${month.slice(0, 4)}` : '/review'}?${params}`
}

export function reportMonthName(month: string): string {
  return new Date(`${month}-01T12:00:00`).toLocaleDateString('en-US', { month: 'long' })
}

export function monthComparisonPeriod(month: string, now = new Date()) {
  const previousMonth = addMonths(month, -1)
  const previousName = reportMonthName(previousMonth).slice(0, 3)
  const throughDay = month === currentMonth(now) ? now.getDate() : null
  if (throughDay === null)
    return { previousMonth, throughDay, label: `vs ${previousName} ${previousMonth.slice(0, 4)}` }
  const currentName = reportMonthName(month).slice(0, 3)
  const previousDay = Math.min(throughDay, daysInMonth(previousMonth))
  return {
    previousMonth,
    throughDay,
    label: `${currentName} 1–${throughDay} vs ${previousName} 1–${previousDay}`,
  }
}
