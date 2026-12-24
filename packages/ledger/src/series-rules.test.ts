import { beforeEach, describe, expect, it } from 'vitest'
import { getEditableExpense, removeExpense, removeRecurringSeries } from './expense-actions.js'
import { expenseOccurrenceKey } from './expense-key.js'
import { saveExpenseReview } from './expense-reviews.js'
import type { Database } from './interface.js'
import { tagExpense } from './lenses.js'
import { runMigrations } from './migrations.js'
import {
  createExpense,
  createPanel,
  getCategoriesByRoute,
  updateExpense,
  type ExpenseRow,
} from './queries.js'
import { changeReceipt, createReceipt } from './receipts.js'
import { seedDefaultData } from './seed.js'
import { applySeriesRules } from './series-rules.js'
import { createTestDatabase } from './test-db.js'

let db: Database
let userId: string
let panelId: string
let categoryId: string

beforeEach(async () => {
  db = createTestDatabase()
  await runMigrations(db)
  const seed = await seedDefaultData(db, 'expense@example.test')
  userId = seed.userId
  panelId = (await createPanel(db, seed.personalRouteId, 'Bills', 'USD', 9, 'monthly')).id
  categoryId = (await getCategoriesByRoute(db, seed.personalRouteId))[0].id
})

const add = (
  date: string,
  copy: { sourceExpenseId?: string; recurrenceDay?: number } = {},
): Promise<ExpenseRow> =>
  createExpense(db, { panelId, categoryId, amount: 1200, currency: 'USD', date, ...copy })

const dayOf = (date: string): number => Number(date.slice(-2))

/** A series that starts on December 3, with charges that two devices added. */
async function series(day: number | null, dates: string[]): Promise<ExpenseRow[]> {
  const first = await add('2026-12-03')
  if (day !== null) await updateExpense(db, first.id, { recurrenceDay: day })
  const charges = []
  for (const date of dates) {
    charges.push(await add(date, { sourceExpenseId: first.id, recurrenceDay: dayOf(date) }))
  }
  return charges
}

const editable = async ({ id }: ExpenseRow) => (await getEditableExpense(db, userId, id))!

async function shownDates(): Promise<string[]> {
  await applySeriesRules(db)
  const rows = await db.query<{ date: string }>(
    `SELECT date FROM expenses WHERE deleted_at IS NULL AND source_expense_id IS NOT NULL
     ORDER BY date`,
  )
  return rows.map((row) => row.date)
}

const addReceipt = (charge: ExpenseRow): Promise<unknown> =>
  createReceipt(db, userId, {
    id: 'receipt',
    expenseKey: expenseOccurrenceKey(charge),
    contentType: 'image/jpeg',
    byteSize: 1000,
  })

describe('two charges in a month of a series that moved to another day', () => {
  it.each([
    [23, '2027-01-23'],
    [3, '2027-01-03'],
  ])('shows only the one on day %i when that is the day of the series', async (day, shown) => {
    await series(day, ['2027-01-03', '2027-01-23', '2027-02-23'])
    expect(await shownDates()).toEqual([shown, '2027-02-23'])
  })

  it('shows the later one when the series has moved on to a third day', async () => {
    await series(28, ['2027-01-03', '2027-01-23'])
    expect(await shownDates()).toEqual(['2027-01-23'])
  })

  it('leaves the updated_at of the hidden one, so that it can come back', async () => {
    const [extra] = await series(23, ['2027-01-03', '2027-01-23'])
    await shownDates()
    expect((await editable(extra)).updated_at).toBe(extra.updated_at)
  })

  it.each<[string, (charge: ExpenseRow) => Promise<unknown>]>([
    [
      'has another amount',
      ({ id }) =>
        db.execute("UPDATE expenses SET amount = 1, updated_at = '2030' WHERE id = ?", [id]),
    ],
    ['has a tag', ({ id }) => tagExpense(db, userId, id, ['work'])],
    ['has a receipt', addReceipt],
    ['has a review', (charge) => saveExpenseReview(db, userId, charge, { buy_again: 'yes' })],
  ])('shows the one on the old day instead when it %s', async (_name, change) => {
    const [old] = await series(23, ['2027-01-03', '2027-01-23'])
    await change(old)
    expect(await shownDates()).toEqual(['2027-01-03'])
  })

  it('shows both when the person changed both', async () => {
    // #given
    const [old, current] = await series(23, ['2027-01-03', '2027-01-23'])

    // #when
    await tagExpense(db, userId, old.id, ['work'])
    await tagExpense(db, userId, current.id, ['work'])

    // #then
    expect(await shownDates()).toEqual(['2027-01-03', '2027-01-23'])
  })

  it('shows none when the person removed one, because they removed that month’s charge', async () => {
    const [, current] = await series(23, ['2027-01-03', '2027-01-23'])
    await removeExpense(db, userId, await editable(current))
    expect(await shownDates()).toEqual([])
  })

  it('goes back to the one on the day of the series when the other loses its receipt', async () => {
    // #given
    const [old] = await series(23, ['2027-01-03', '2027-01-23'])
    await addReceipt(old)
    await applySeriesRules(db)

    // #when
    await changeReceipt(db, userId, 'receipt', { deleted_at: '2027-02-01T00:00:00.000Z' })

    // #then
    expect(await shownDates()).toEqual(['2027-01-23'])
  })

  it('shows the other one when the series ended before this one', async () => {
    await series(23, ['2027-01-03', '2027-01-23'])
    await db.execute(
      "UPDATE expenses SET recurrence_end_date = '2027-01-10' WHERE source_expense_id IS NULL",
    )
    expect(await shownDates()).toEqual(['2027-01-03'])
  })

  it('shows none after the person stopped the series from the shown one', async () => {
    const [, current] = await series(23, ['2027-01-03', '2027-01-23'])
    await applySeriesRules(db)
    await removeRecurringSeries(db, userId, await editable(current))
    expect(await shownDates()).toEqual([])
  })

  it('shows one again after that stop is undone', async () => {
    // #given
    const [old] = await series(3, ['2027-01-03', '2027-01-23'])
    await applySeriesRules(db)
    const stop = await removeRecurringSeries(db, userId, await editable(old))

    // #when
    await stop.undo()

    // #then
    expect(await shownDates()).toEqual(['2027-01-03'])
  })

  it('keeps the extra one hidden once the series is not in a recurring panel any more', async () => {
    // #given
    await series(23, ['2027-01-03', '2027-01-23'])
    await applySeriesRules(db)

    // #when
    await db.execute('UPDATE panels SET recurrence_type = NULL WHERE id = ?', [panelId])

    // #then
    expect(await shownDates()).toEqual(['2027-01-23'])
  })
})

it('leaves a charge removed that the person removes meanwhile', async () => {
  // #given
  const [extra] = await series(23, ['2027-01-03', '2027-01-23'])
  const removedAt = '2027-01-24T00:00:00.000Z'
  const whileRemoving: Database = {
    ...db,
    query: async (sql, params) => {
      const rows = await db.query(sql, params)
      await db.execute('UPDATE expenses SET deleted_at = ? WHERE id = ?', [removedAt, extra.id])
      return rows as never
    },
  }

  // #when
  await applySeriesRules(whileRemoving)

  // #then
  expect((await editable(extra)).deleted_at).toBe(removedAt)
})

it('shows the one on the old day once the move is taken back', async () => {
  await series(null, ['2027-01-03', '2027-01-23'])
  expect(await shownDates()).toEqual(['2027-01-03'])
})

it('shows the one at the end of the month when the series is still on day 31', async () => {
  // #given
  const { id } = await add('2026-12-31')
  await add('2027-02-28', { sourceExpenseId: id })
  await add('2027-02-23', { sourceExpenseId: id, recurrenceDay: 23 })

  // #then
  expect(await shownDates()).toEqual(['2027-02-28'])
})

it.each(['2026-11-03', '2026-11-05'])(
  'leaves a second charge on %s that an older version made, also after a move',
  async (date) => {
    // #given
    const first = await add('2026-10-03')
    const copy = { sourceExpenseId: first.id, recurrenceDay: 3 }
    await add('2026-11-03', copy)
    await add(date, copy)

    // #when
    await updateExpense(db, first.id, { recurrenceDay: 23 })

    // #then
    expect(await shownDates()).toEqual(['2026-11-03', date])
  },
)
