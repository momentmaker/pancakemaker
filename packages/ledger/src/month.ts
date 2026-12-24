// Shift a `YYYY-MM` month string by `delta` months (negative goes back). Shared
// by the MonthPicker arrows and the keyboard month-scrub (`[` / `]`).
export function addMonths(month: string, delta: number): string {
  const [year, m] = month.split('-')
  const date = new Date(parseInt(year), parseInt(m) - 1 + delta)
  const y = date.getFullYear()
  const mo = String(date.getMonth() + 1).padStart(2, '0')
  return `${y}-${mo}`
}

export function localDateString(date = new Date()): string {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

export function addDays(date: string, days: number): string {
  const shifted = new Date(`${date}T00:00:00Z`)
  shifted.setUTCDate(shifted.getUTCDate() + days)
  return shifted.toISOString().slice(0, 10)
}

export function currentMonth(date = new Date()): string {
  return localDateString(date).slice(0, 7)
}

export function isMonth(value: unknown): value is string {
  return typeof value === 'string' && /^(?:19\d{2}|[2-9]\d{3})-(?:0[1-9]|1[0-2])$/.test(value)
}

export function daysInMonth(month: string): number {
  const [year, index] = month.split('-').map(Number)
  return new Date(year, index, 0).getDate()
}

export function formatMonth(month: string): string {
  const [year, index] = month.split('-').map(Number)
  return new Date(year, index - 1).toLocaleDateString('en-US', { month: 'long', year: 'numeric' })
}
