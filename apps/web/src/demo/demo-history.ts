import { daysInMonth } from '@pancakemaker/ledger/month'
import type { DemoExpense, DemoPersona } from './demo-personas.js'

const YEARS_BACK = 2

export interface DatedExpense extends DemoExpense {
  date: string
}

export interface DemoSeries extends DemoExpense {
  since: string
  /** What it cost before each of these days, the earliest first. */
  olderPrices: { before: string; amount: number }[]
}

/** Numbers from 0 to 1 that only look random, so that the demo is the same on every visit. */
function numbersFrom(seed: string): () => number {
  let state = 0x811c9dc5
  for (const character of seed) {
    state = Math.imul(state ^ character.charCodeAt(0), 0x01000193)
  }
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state)
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 0x100000000
  }
}

const twoDigits = (value: number): string => String(value).padStart(2, '0')

function dayIn(month: string, part: number): string {
  return `${month}-${twoDigits(1 + Math.floor(part * daysInMonth(month)))}`
}

function yearsUntil(today: string): number[] {
  const year = Number(today.slice(0, 4))
  return Array.from({ length: YEARS_BACK + 1 }, (_, index) => year - YEARS_BACK + index)
}

const MONTHS = Array.from({ length: 12 }, (_, index) => twoDigits(index + 1))

const comesBack = ({ panels }: DemoPersona, { panelIndex }: DemoExpense): boolean =>
  panels[panelIndex].recurrenceType !== null

/** The expenses of the last two years and this one, up to today. */
export function demoExpenses(persona: DemoPersona, today: string): DatedExpense[] {
  const expenses: DatedExpense[] = []
  const add = (expense: DemoExpense, date: string, amount = expense.amount): void => {
    if (date <= today) expenses.push({ ...expense, date, amount })
  }

  for (const year of yearsUntil(today)) {
    const once = numbersFrom(`${persona.slug}/${year}`)
    for (const expense of persona.occasional) {
      const date = dayIn(`${year}-${MONTHS[Math.floor(once() * 12)]}`, once())
      if (!comesBack(persona, expense)) add(expense, date)
    }
    for (const month of MONTHS.map((value) => `${year}-${value}`)) {
      const often = numbersFrom(`${persona.slug}/${month}`)
      for (const expense of persona.regulars) {
        for (let time = 0; time < expense.timesPerMonth; time++) {
          const date = dayIn(month, often())
          add(expense, date, Math.round(expense.amount * (0.8 + 0.4 * often())))
        }
      }
    }
  }

  const now = numbersFrom(`${persona.slug}/now`)
  const dayOfMonth = Number(today.slice(8))
  for (const expense of persona.thisMonth) {
    const day = twoDigits(1 + Math.floor(now() * dayOfMonth))
    if (!comesBack(persona, expense)) add(expense, `${today.slice(0, 8)}${day}`)
  }
  return expenses
}

/** The charges that come back each month. The first one gets more expensive every March. */
export function demoSeries(persona: DemoPersona, today: string): DemoSeries[] {
  const [firstYear, ...laterYears] = yearsUntil(today)
  const days = numbersFrom(`${persona.slug}/series`)
  return [...persona.thisMonth, ...persona.occasional]
    .filter((expense) => comesBack(persona, expense))
    .map((expense, index) => ({
      ...expense,
      // A review shows only in the month of its charge, so that has to be there from the first day.
      since: `${firstYear}-01-${expense.review ? '01' : twoDigits(1 + Math.floor(days() * 28))}`,
      olderPrices:
        index > 0
          ? []
          : laterYears.map((year, place) => ({
              before: `${year}-03-01`,
              amount: expense.amount - 100 * (laterYears.length - place),
            })),
    }))
}
