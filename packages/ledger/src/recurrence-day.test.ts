import { beforeEach, describe, expect, it } from 'vitest'
import {
  changeRecurrenceDay,
  editExpense,
  getEditableExpense,
  removeExpense,
  removeRecurringSeries,
  type EditableExpense,
} from './expense-actions.js'
import type { Database } from './interface.js'
import { runMigrations } from './migrations.js'
import { createExpense, createPanel, getCategoriesByRoute, type ExpenseRow } from './queries.js'
import { generateRecurringExpenses } from './recurring-generator.js'
import { seedDefaultData } from './seed.js'
import { createTestDatabase } from './test-db.js'

let db: Database
let userId: string
let routeId: string
let categoryId: string

beforeEach(async () => {
  db = createTestDatabase()
  await runMigrations(db)
  const seed = await seedDefaultData(db, 'expense@example.test')
  userId = seed.userId
  routeId = seed.personalRouteId
  categoryId = (await getCategoriesByRoute(db, routeId))[0].id
})

async function addFirstCharge(
  date: string,
  recurrence: 'monthly' | 'annual' | null = 'monthly',
): Promise<string> {
  const panel = await createPanel(db, routeId, 'Bills', 'USD', 9, recurrence)
  const first = await createExpense(db, {
    panelId: panel.id,
    categoryId,
    amount: 1200,
    currency: 'USD',
    date,
    description: 'hosting',
  })
  return first.id
}

const charge = async (id: string): Promise<EditableExpense> =>
  (await getEditableExpense(db, userId, id))!

async function chargeOn(date: string): Promise<EditableExpense> {
  const [row] = await db.query<ExpenseRow>('SELECT * FROM expenses WHERE date = ?', [date])
  return charge(row.id)
}

async function liveDates(): Promise<string[]> {
  const rows = await db.query<{ date: string }>(
    'SELECT date FROM expenses WHERE deleted_at IS NULL ORDER BY date',
  )
  return rows.map((row) => row.date)
}

async function sentChanges(): Promise<unknown[]> {
  const rows = await db.query<{ payload: string }>(
    "SELECT payload FROM sync_log WHERE table_name = 'expenses' ORDER BY id",
  )
  return rows.map((row) => JSON.parse(row.payload))
}

describe('changeRecurrenceDay', () => {
  it('moves the charges to come and leaves the past ones', async () => {
    // #given
    await addFirstCharge('2026-10-03')
    await generateRecurringExpenses(db, '2026-12-24')

    // #when
    await changeRecurrenceDay(db, userId, await chargeOn('2026-12-03'), 23)
    await generateRecurringExpenses(db, '2027-02-28')

    // #then
    expect(await liveDates()).toEqual([
      '2026-10-03',
      '2026-11-03',
      '2026-12-03',
      '2027-01-23',
      '2027-02-23',
    ])
  })

  it('works from the first charge of the series', async () => {
    // #given
    const first = await addFirstCharge('2026-12-20')

    // #when
    await changeRecurrenceDay(db, userId, await charge(first), 5)
    await generateRecurringExpenses(db, '2027-01-31')

    // #then
    expect(await liveDates()).toEqual(['2026-12-20', '2027-01-05'])
  })

  it('goes back to the old day with an undo', async () => {
    // #given
    const first = await addFirstCharge('2026-12-31')
    const change = await changeRecurrenceDay(db, userId, await charge(first), 5)

    // #when
    await change.undo()
    await generateRecurringExpenses(db, '2027-01-31')

    // #then
    expect(await liveDates()).toEqual(['2026-12-31', '2027-01-31'])
  })

  it('tells the other devices only about the day, also when it is undone', async () => {
    // #given
    const first = await addFirstCharge('2026-12-03')
    await db.execute('DELETE FROM sync_log')

    // #when
    const change = await changeRecurrenceDay(db, userId, await charge(first), 23)
    await change.undo()

    // #then
    expect(await sentChanges()).toEqual([
      { id: first, recurrence_day: 23, updated_at: expect.any(String) },
      { id: first, recurrence_day: null, updated_at: expect.any(String) },
    ])
  })

  it('isn’t told to the other devices again by an edit of the first charge', async () => {
    // #given
    const first = await charge(await addFirstCharge('2026-12-03'))
    await db.execute('DELETE FROM sync_log')

    // #when
    await editExpense(db, userId, first, {
      panelId: first.panel_id,
      categoryId: first.category_id,
      amount: 1300,
      date: first.date,
      description: 'hosting',
    })

    // #then
    const [sent] = await sentChanges()
    expect(sent).toMatchObject({ id: first.id, amount: 1300 })
    expect(sent).not.toHaveProperty('recurrence_day')
  })

  it.each([0, 29, 3.5, Number.NaN])('refuses day %s', async (day) => {
    const first = await charge(await addFirstCharge('2026-12-03'))
    await expect(changeRecurrenceDay(db, userId, first, day)).rejects.toThrow(
      'Choose a day from 1 to 28.',
    )
  })

  it.each(['annual', null] as const)(
    'refuses a charge in a panel with %s charges',
    async (type) => {
      const first = await charge(await addFirstCharge('2026-12-03', type))
      await expect(changeRecurrenceDay(db, userId, first, 23)).rejects.toThrow(
        'Only a monthly charge can move to another day.',
      )
    },
  )

  it('refuses a series that was stopped', async () => {
    // #given
    const first = await addFirstCharge('2026-10-03')
    await generateRecurringExpenses(db, '2026-12-24')
    await removeRecurringSeries(db, userId, await chargeOn('2026-12-03'))

    // #then
    await expect(changeRecurrenceDay(db, userId, await charge(first), 23)).rejects.toThrow(
      'This series was stopped, so it has no next charge.',
    )
  })

  it('refuses a series whose first charge was removed', async () => {
    // #given
    const first = await addFirstCharge('2026-11-03')
    await generateRecurringExpenses(db, '2026-12-24')
    await removeExpense(db, userId, await charge(first))

    // #then
    await expect(changeRecurrenceDay(db, userId, await chargeOn('2026-12-03'), 23)).rejects.toThrow(
      'This series was stopped, so it has no next charge.',
    )
  })

  it('refuses a charge that changed since it was opened', async () => {
    // #given
    const opened = await charge(await addFirstCharge('2026-12-03'))
    await db.execute('UPDATE expenses SET amount = 1500')

    // #then
    await expect(changeRecurrenceDay(db, userId, opened, 23)).rejects.toThrow(
      'This expense changed.',
    )
  })
})
