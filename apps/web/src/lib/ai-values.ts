import { parseAmount } from '@pancakemaker/ledger/amount'
import { formatCurrency } from '@pancakemaker/ledger/format'

export function formatDate(date: string): string {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  })
}

export interface Money {
  amount: string
  currency: string | null
}

export function formatAmount({ amount, currency }: Money): string {
  if (currency === null) return amount
  const isNegative = amount.startsWith('-')
  const cents = parseAmount(isNegative ? amount.slice(1) : amount)
  if (cents === null) return `${amount} ${currency}`
  return formatCurrency(isNegative ? -cents : cents, currency)
}
