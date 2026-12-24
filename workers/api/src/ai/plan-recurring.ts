import {
  belongsToSeries,
  changeRecurrenceDay,
  endSeries,
  getEditableExpense,
  getRunningSeries,
  removeExpense,
  type EditableExpense,
} from '@pancakemaker/ledger/expense-actions'
import type { Database } from '@pancakemaker/ledger/interface'
import {
  changedExpense,
  currentExpenses,
  planItems,
  type EditPlan,
  type PlannedChange,
} from './edits.js'
import { getExpense } from './reads.js'
import { readExpense, readSeries } from './snapshots.js'

export interface RecurringChange {
  id: string // of any charge of the series
  version: string
  day?: number
  stop_after?: boolean
}

const DAY_OR_STOP = 'Give either day or stop_after: true'
const NOT_REPEATING = 'This expense doesn’t repeat'
const REPEATED_SERIES = 'This series is in the call more than once'
const STOPPED =
  'This series was stopped, so no more charges are added. Use delete_expenses for any that should go'

const seriesOf = ({ id, source_expense_id }: EditableExpense): string => source_expense_id ?? id

async function laterCharges(tx: Database, charge: EditableExpense): Promise<string[]> {
  const rows = await tx.query<{ id: string }>(
    `SELECT id FROM expenses
     WHERE source_expense_id = ? AND date > ? AND deleted_at IS NULL ORDER BY date`,
    [seriesOf(charge), charge.date],
  )
  return rows.map((row) => row.id)
}

// The later charges go first, because an undo starts with the last change: a charge can only come
// back once its series goes on.
async function stopAfter(
  tx: Database,
  userId: string,
  charge: EditableExpense,
  later: string[],
): Promise<PlannedChange[]> {
  const changes: PlannedChange[] = []
  for (const id of later) {
    const before = await readExpense(tx, id)
    await removeExpense(tx, userId, (await getEditableExpense(tx, userId, id))!)
    changes.push(await changedExpense(tx, id, before))
  }
  const ended = await changedSeries(tx, seriesOf(charge), () =>
    endSeries(tx, userId, seriesOf(charge), charge.date),
  )
  return [...changes, ended]
}

async function changedSeries(
  tx: Database,
  id: string,
  change: () => Promise<unknown>,
): Promise<PlannedChange> {
  const before = await readSeries(tx, id)
  await change()
  const after = await readSeries(tx, id)
  const version = (await getExpense(tx, id))?.version ?? null
  return { change: { table: 'expenses', id, before, after }, version }
}

export function planRecurring(
  tx: Database,
  userId: string,
  items: RecurringChange[],
): Promise<EditPlan> {
  const findCurrent = currentExpenses(tx, userId)
  const seen = new Set<string>()
  return planItems(items, async (input, problems) => {
    const { id, day, stop_after = false } = input
    if ((day !== undefined) === stop_after) problems.push({ message: DAY_OR_STOP })
    const charge = await findCurrent(input, problems)
    if (!charge || problems.length > 0) return null
    if (!belongsToSeries(charge)) {
      problems.push({ message: NOT_REPEATING })
      return null
    }
    const series = seriesOf(charge)
    if (seen.has(series)) {
      problems.push({ message: REPEATED_SERIES })
      return null
    }
    seen.add(series)

    const isRunning = (await getRunningSeries(tx, userId, charge)) !== null
    const later = await laterCharges(tx, charge)
    if (!isRunning) {
      if (stop_after && later.length === 0) return { skipped: 'no_change', id }
      problems.push({ message: STOPPED })
      return null
    }
    if (day === undefined) return { changes: await stopAfter(tx, userId, charge, later) }
    if ((await readSeries(tx, series))?.series?.day === day) return { skipped: 'no_change', id }
    return changedSeries(tx, series, () => changeRecurrenceDay(tx, userId, charge, day))
  })
}
