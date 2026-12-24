import { matchNames } from './expense-names.js'
import { yearOverYear } from './year.js'

export type ReportRoute = 'personal' | 'business'

export interface YearExpense {
  id: string
  date: string
  amount: number
  currency: string
  description: string | null
  category_id: string
  category_name: string
  category_color: string
  route_type: ReportRoute
}

export interface TwoYears<T> {
  earlier: T
  later: T
}

/** A route that one of the years has too few months of to compare it. */
export interface LeftOutRoute {
  route: ReportRoute
  year: string
  months: number
}

export interface NameChange {
  name: string // as in the newest expense, and empty without a description
  earlier: { count: number; total: number }
  later: { count: number; total: number }
  difference: number
}

/** Why a category changed. The parts add up to its difference. */
export interface ChangeParts {
  onlyLater: number
  onlyEarlier: number
  often: number
  perTime: number
}

export interface CategoryChange {
  id: string
  name: string
  color: string
  route: ReportRoute
  earlier: number
  later: number
  difference: number
  parts: ChangeParts
  names: NameChange[]
}

const ROUTES: ReportRoute[] = ['personal', 'business']

/** Leaves out a route with fewer than half as many months with expenses in one of the years. */
export function comparedRoutes(
  expenses: TwoYears<YearExpense[]>,
  years: TwoYears<string>,
): { compared: ReportRoute[]; leftOut: LeftOutRoute[] } {
  const compared: ReportRoute[] = []
  const leftOut: LeftOutRoute[] = []
  for (const route of ROUTES) {
    const monthsOf = (rows: YearExpense[]): number =>
      new Set(rows.filter((row) => row.route_type === route).map(({ date }) => date.slice(0, 7)))
        .size
    const [earlier, later] = [monthsOf(expenses.earlier), monthsOf(expenses.later)]
    if (earlier + later === 0) continue
    if (earlier * 2 < later) leftOut.push({ route, year: years.earlier, months: earlier })
    else if (later * 2 < earlier) leftOut.push({ route, year: years.later, months: later })
    else compared.push(route)
  }
  return { compared, leftOut }
}

interface Converted {
  expense: YearExpense
  amount: number
}

function groupBy<T>(items: T[], keyOf: (item: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>()
  for (const item of items) {
    const key = keyOf(item)
    const group = groups.get(key)
    if (group) group.push(item)
    else groups.set(key, [item])
  }
  return groups
}

const totalOf = (expenses: Converted[]): number =>
  expenses.reduce((total, { amount }) => total + amount, 0)

const bySizeThenName = (
  a: { difference: number; name: string },
  b: { difference: number; name: string },
): number => Math.abs(b.difference) - Math.abs(a.difference) || a.name.localeCompare(b.name)

function nameChanges({ earlier, later }: TwoYears<Converted[]>): NameChange[] {
  const descriptionOf = ({ expense }: Converted): string => expense.description ?? ''
  const groups = matchNames(earlier.map(descriptionOf), later.map(descriptionOf))
  const keyOf = (item: Converted): string => groups.get(descriptionOf(item))!
  const inEarlier = groupBy(earlier, keyOf)
  const inLater = groupBy(later, keyOf)
  return [...new Set([...inEarlier.keys(), ...inLater.keys()])]
    .map((key) => {
      const [before, after] = [inEarlier.get(key) ?? [], inLater.get(key) ?? []]
      const newest = [...before, ...after].reduce((a, b) =>
        b.expense.date >= a.expense.date ? b : a,
      )
      return {
        name: key === '' ? '' : descriptionOf(newest).trim(),
        earlier: { count: before.length, total: totalOf(before) },
        later: { count: after.length, total: totalOf(after) },
        difference: totalOf(after) - totalOf(before),
      }
    })
    .filter(({ difference }) => difference !== 0)
    .sort(bySizeThenName)
}

function partsOf(names: NameChange[]): ChangeParts {
  const parts: ChangeParts = { onlyLater: 0, onlyEarlier: 0, often: 0, perTime: 0 }
  for (const { earlier, later, difference } of names) {
    if (earlier.count === 0) parts.onlyLater += difference
    else if (later.count === 0) parts.onlyEarlier += difference
    else {
      const often = Math.round(((later.count - earlier.count) * earlier.total) / earlier.count)
      parts.often += often
      parts.perTime += difference - often
    }
  }
  return parts
}

/** The categories that changed, the largest change first, each with the reasons. */
export function compareYears(
  earlier: YearExpense[],
  later: YearExpense[],
  convert: (amount: number, currency: string) => number,
): CategoryChange[] {
  const converted = (expenses: YearExpense[]): Map<string, Converted[]> =>
    groupBy(
      expenses.map((expense) => ({ expense, amount: convert(expense.amount, expense.currency) })),
      ({ expense }) => expense.category_id,
    )
  const [inEarlier, inLater] = [converted(earlier), converted(later)]
  return [...new Set([...inEarlier.keys(), ...inLater.keys()])]
    .map((id) => {
      const years = { earlier: inEarlier.get(id) ?? [], later: inLater.get(id) ?? [] }
      const [{ expense }] = [...years.later, ...years.earlier]
      const names = nameChanges(years)
      const totals = { earlier: totalOf(years.earlier), later: totalOf(years.later) }
      return {
        id,
        name: expense.category_name,
        color: expense.category_color,
        route: expense.route_type,
        ...totals,
        difference: totals.later - totals.earlier,
        parts: partsOf(names),
        names,
      }
    })
    .filter(({ difference }) => difference !== 0)
    .sort(bySizeThenName)
}

export interface YearComparison {
  compared: ReportRoute[]
  leftOut: LeftOutRoute[]
  percent: number | null
  earlierMonths: number[] | null
  categories: CategoryChange[]
  unconverted: string[] // categories with an amount in a currency without a rate
}

/** Compares the routes that both years have enough of. */
export function compareWithYear({
  expenses,
  years,
  convert,
  canConvert,
}: {
  expenses: TwoYears<YearExpense[]>
  years: TwoYears<string>
  convert: (amount: number, currency: string) => number
  canConvert: (currency: string) => boolean
}): YearComparison {
  const { compared, leftOut } = comparedRoutes(expenses, years)
  const isCompared = ({ route_type }: YearExpense): boolean => compared.includes(route_type)
  const [earlier, later] = [expenses.earlier.filter(isCompared), expenses.later.filter(isCompared)]
  const unconverted = new Map(
    [...earlier, ...later]
      .filter(({ currency }) => !canConvert(currency))
      .map((expense) => [expense.category_id, expense.category_name]),
  )
  const canCompare = ({ category_id }: YearExpense): boolean => !unconverted.has(category_id)
  const sum = (rows: YearExpense[]): number =>
    rows.reduce((total, { amount, currency }) => total + convert(amount, currency), 0)
  const canShowMonths =
    leftOut.length === 0 &&
    compared.length > 0 &&
    earlier.every(({ currency }) => canConvert(currency))
  const months = Array<number>(12).fill(0)
  for (const { date, amount, currency } of earlier) {
    months[Number(date.slice(5, 7)) - 1] += convert(amount, currency)
  }
  return {
    compared,
    leftOut,
    percent: unconverted.size > 0 ? null : yearOverYear(sum(later), sum(earlier)),
    earlierMonths: canShowMonths ? months : null,
    categories: compareYears(earlier.filter(canCompare), later.filter(canCompare), convert),
    unconverted: [...unconverted.values()].sort((a, b) => a.localeCompare(b)),
  }
}
