export function isImportDate(value: string): boolean {
  if (!/^(?:19\d{2}|[2-9]\d{3})-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(`${value}T00:00:00.000Z`)
  return !Number.isNaN(date.valueOf()) && date.toISOString().startsWith(value)
}

// Parse decimal money as integer cents. Reject extra precision instead of rounding it.
export function parseCents(value: string, decimal: string, group: string | null): number | null {
  const negative = value.startsWith('-') || (value.startsWith('(') && value.endsWith(')'))
  const unsigned =
    value.startsWith('(') && value.endsWith(')') ? value.slice(1, -1) : value.replace(/^[-+]/, '')
  const [whole, fraction = '', extra] = unsigned.split(decimal)
  if (extra !== undefined || !/^\d{0,2}$/.test(fraction)) return null
  const groups =
    group === ' ' ? whole.split(/[ \u00a0\u202f]/u) : group ? whole.split(group) : [whole]
  const groupedDigits =
    groups.length > 1 &&
    /^\d{1,3}$/.test(groups[0]) &&
    groups.slice(1).every((part) => /^\d{3}$/.test(part))
  const ungroupedDigits = /^\d+$/.test(whole) || (whole === '' && fraction !== '')
  if (!groupedDigits && (groups.length > 1 || !ungroupedDigits)) return null
  const cents = Number(groups.join('')) * 100 + Number(fraction.padEnd(2, '0'))
  return Number.isSafeInteger(cents) ? (negative ? -cents : cents) : null
}
