import { nameKey } from '../expense-names'
import { yearDateAtCutoff } from '../year'
import {
  compareWithYear,
  type CategoryChange,
  type YearComparison,
  type YearExpense,
} from '../year-comparison'

export const FEWEST_EXPENSES = 10
const MOST_LAYERS = 5
const FEWEST_VISITS = 3
const SHORTEST_QUIET = 3
const DAY_MS = 24 * 60 * 60 * 1000

export interface StoryLayer {
  name: string
  color: string
  amount: number
}

export interface StoryChange {
  name: string
  difference: number
}

export interface RunningSeries {
  name: string
  since: string
}

/**
 * Months are YYYY-MM. Amounts are in the home currency, except for the biggest expense.
 * `withoutRate` says that amounts are missing, because their currency has no exchange rate.
 */
export type StoryCard =
  | { kind: 'cover'; year: string; through: string | null; layers: StoryLayer[] }
  | {
      kind: 'flipped'
      count: number
      before: { year: string; count: number; through: string | null } | null
      busiest: { month: string; count: number }
    }
  | { kind: 'stack'; layers: StoryLayer[]; withoutRate: boolean }
  | { kind: 'regular'; name: string; count: number }
  | {
      kind: 'biggest'
      name: string
      category: string
      month: string
      amount: number
      currency: string
      withoutRate: boolean
    }
  | { kind: 'quiet'; days: number; from: string; to: string }
  | {
      kind: 'changed'
      /** The year it is compared with, and the last day of it that counts. */
      year: string
      through: string | null
      risen: StoryChange | null
      sunk: StoryChange | null
      withoutRate: boolean
    }
  | { kind: 'steady'; count: number; oldest: RunningSeries }
  | {
      kind: 'summary'
      year: string
      count: number
      total: number | null
      busiest: string
      layers: StoryLayer[]
      regular: number | null
      quietDays: number | null
      withoutRate: boolean
    }

type CardOf<K extends StoryCard['kind']> = Extract<StoryCard, { kind: K }>

export interface YearStoryInput {
  year: string
  /** The last day that counts, while the year still runs. */
  through: string | null
  expenses: YearExpense[]
  before: { year: string; expenses: YearExpense[] } | null
  series: RunningSeries[]
  convert: (amount: number, currency: string) => number
  canConvert: (currency: string) => boolean
}

interface Tally {
  count: number
  total: number
  newest: YearExpense
}

function tallyBy(
  { expenses, convert }: YearStoryInput,
  keyOf: (expense: YearExpense) => string,
): Map<string, Tally> {
  const tallies = new Map<string, Tally>()
  for (const expense of expenses) {
    const key = keyOf(expense)
    const { count, total, newest } = tallies.get(key) ?? { count: 0, total: 0, newest: expense }
    tallies.set(key, {
      count: count + 1,
      total: total + convert(expense.amount, expense.currency),
      newest: expense.date >= newest.date ? expense : newest,
    })
  }
  return tallies
}

const isWithoutRate = ({ expenses, canConvert }: YearStoryInput): boolean =>
  expenses.some(({ currency }) => !canConvert(currency))

function totalOf({ expenses, convert, canConvert }: YearStoryInput): number | null {
  if (!expenses.some(({ currency }) => canConvert(currency))) return null
  return expenses.reduce((sum, { amount, currency }) => sum + convert(amount, currency), 0)
}

function layersOf(input: YearStoryInput): StoryLayer[] {
  return [...tallyBy(input, ({ category_id }) => category_id).values()]
    .filter(({ total }) => total > 0)
    .sort((a, b) => b.total - a.total)
    .slice(0, MOST_LAYERS)
    .map(({ newest, total }) => ({
      name: newest.category_name,
      color: newest.category_color,
      amount: total,
    }))
}

function busiestMonth(input: YearStoryInput): { month: string; count: number } {
  const [[month, { count }]] = [...tallyBy(input, ({ date }) => date.slice(0, 7))].sort(
    ([a, one], [b, other]) => other.count - one.count || a.localeCompare(b),
  )
  return { month, count }
}

function theRegular(input: YearStoryInput): CardOf<'regular'> | null {
  const [regular] = [...tallyBy(input, ({ description }) => nameKey(description))]
    .filter(([key, { count }]) => key !== '' && count >= FEWEST_VISITS)
    .map(([, tally]) => tally)
    .sort((a, b) => b.count - a.count || b.total - a.total)
  if (!regular) return null
  return { kind: 'regular', name: regular.newest.description!.trim(), count: regular.count }
}

function theBiggest(input: YearStoryInput): CardOf<'biggest'> | null {
  const { expenses, convert } = input
  let biggest: { expense: YearExpense; amount: number } | null = null
  for (const expense of expenses) {
    const amount = convert(expense.amount, expense.currency)
    if (amount > (biggest?.amount ?? 0)) biggest = { expense, amount }
  }
  if (!biggest) return null
  const { description, category_name: category, date, amount, currency } = biggest.expense
  const name = description?.trim() ?? ''
  const what = { name, category, month: date.slice(0, 7), amount, currency }
  return { kind: 'biggest', ...what, withoutRate: isWithoutRate(input) }
}

const dayAfter = (date: string, days: number): string =>
  new Date(Date.parse(date) + days * DAY_MS).toISOString()

// Only between two expenses, because before the first one nobody may have logged any.
function theQuietDays({ expenses }: YearStoryInput): CardOf<'quiet'> | null {
  const dates = [...new Set(expenses.map(({ date }) => date))].sort()
  let quiet: CardOf<'quiet'> | null = null
  for (let index = 1; index < dates.length; index++) {
    const days = Math.round((Date.parse(dates[index]) - Date.parse(dates[index - 1])) / DAY_MS) - 1
    if (days < SHORTEST_QUIET || days <= (quiet?.days ?? 0)) continue
    const [from, to] = [dayAfter(dates[index - 1], 1), dayAfter(dates[index], -1)]
    quiet = { kind: 'quiet', days, from: from.slice(0, 7), to: to.slice(0, 7) }
  }
  return quiet
}

function whatChanged(
  comparison: YearComparison,
  before: { year: string; through: string | null },
): CardOf<'changed'> | null {
  const most = (sign: 1 | -1): StoryChange | null => {
    const changes = comparison.categories.filter(({ difference }) => difference * sign > 0)
    // They come sorted by the size of the difference.
    const change: CategoryChange | undefined = changes[0]
    return change ? { name: change.name, difference: change.difference } : null
  }
  const [risen, sunk] = [most(1), most(-1)]
  const withoutRate = comparison.unconverted.length > 0
  return risen || sunk ? { kind: 'changed', ...before, risen, sunk, withoutRate } : null
}

function theSteady({ series, year, through }: YearStoryInput): CardOf<'steady'> | null {
  const running = series
    .filter(({ since }) => since <= (through ?? `${year}-12-31`))
    .sort((a, b) => a.since.localeCompare(b.since))
  return running.length === 0 ? null : { kind: 'steady', count: running.length, oldest: running[0] }
}

/** The year before, if every route was logged well enough in both years. */
function comparable(input: YearStoryInput): YearComparison | null {
  if (!input.before) return null
  const { convert, canConvert } = input
  const comparison = compareWithYear({
    expenses: { earlier: input.before.expenses, later: input.expenses },
    years: { earlier: input.before.year, later: input.year },
    convert,
    canConvert,
  })
  return comparison.compared.length > 0 && comparison.leftOut.length === 0 ? comparison : null
}

/** The cards of a year, or none when there is too little to tell. */
export function tellYear(input: YearStoryInput): StoryCard[] {
  const { year, through, expenses, before } = input
  if (expenses.length < FEWEST_EXPENSES) return []
  const layers = layersOf(input)
  const withoutRate = isWithoutRate(input)
  const busiest = busiestMonth(input)
  const regular = theRegular(input)
  const quiet = theQuietDays(input)
  const comparison = comparable(input)
  const earlier =
    comparison && before
      ? { year: before.year, through: through && yearDateAtCutoff(before.year, through) }
      : null
  const count = expenses.length
  const cards: (StoryCard | null)[] = [
    { kind: 'cover', year, through, layers },
    {
      kind: 'flipped',
      count,
      before: earlier && before && { ...earlier, count: before.expenses.length },
      busiest,
    },
    layers.length > 1 ? { kind: 'stack', layers, withoutRate } : null,
    regular,
    theBiggest(input),
    quiet,
    comparison && earlier && whatChanged(comparison, earlier),
    theSteady(input),
    {
      kind: 'summary',
      year,
      count,
      total: totalOf(input),
      busiest: busiest.month,
      layers,
      regular: regular?.count ?? null,
      quietDays: quiet?.days ?? null,
      withoutRate,
    },
  ]
  return cards.filter((card) => card !== null)
}
