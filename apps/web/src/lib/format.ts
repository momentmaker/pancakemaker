export function formatCurrency(cents: number, currency: string): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency,
    minimumFractionDigits: 2,
  }).format(cents / 100)
}

export function formatSpendingChange(cents: number, currency: string): string {
  if (cents === 0) return 'No change'
  return `${cents > 0 ? '+' : '−'}${formatCurrency(Math.abs(cents), currency)}`
}
