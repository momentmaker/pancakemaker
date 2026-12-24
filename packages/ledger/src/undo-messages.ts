import { formatCurrency } from './format.js'

interface DescribedExpense {
  description: string | null
  amount: number
  currency: string
}

function nameOf(expense: DescribedExpense): string {
  return expense.description || 'expense'
}

export function addedMessage(expense: DescribedExpense & { date: string }): string {
  const day = new Date(`${expense.date}T00:00:00`).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  })
  return `Added ${nameOf(expense)} · ${formatCurrency(expense.amount, expense.currency)} for ${day}`
}

export function deletedMessage(expense: DescribedExpense): string {
  return `Deleted ${nameOf(expense)} · ${formatCurrency(expense.amount, expense.currency)}`
}

export function stoppedMessage(expense: DescribedExpense): string {
  return `Stopped ${nameOf(expense)} repeating`
}

export function repeatDayMessage(expense: DescribedExpense, day: number): string {
  return `Changed ${nameOf(expense)} to repeat on day ${day}`
}
