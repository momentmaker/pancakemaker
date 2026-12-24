import { beforeEach, describe, expect, it } from 'vitest'
import {
  changeRecurrenceDay,
  editExpense,
  getEditableExpense,
  getMonthlySeries,
  removeExpense,
  removeRecurringSeries,
  type EditableExpense,
} from './expense-actions.js'
import type { Database } from './interface.js'
import { runMigrations } from './migrations.js'
import { createExpense, createPanel, getCategoriesByRoute, type ExpenseRow } from './queries.js'
import { getUnlinkedReceipts } from './receipts.js'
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

describe('editExpense with another day for the series', () => {
  const edited = ({ panel_id, category_id, date, description }: EditableExpense, day: number) => ({
    panelId: panel_id,
    categoryId: category_id,
    amount: 1500,
    date,
    description: description ?? '',
    recurrenceDay: day,
  })

  async function shown(): Promise<string[]> {
    const rows = await db.query<ExpenseRow>(
      'SELECT * FROM expenses WHERE deleted_at IS NULL ORDER BY date',
    )
    return rows.map((row) => `${row.date} ${row.amount}`)
  }

  it.each([
    ['the first charge', '2026-11-03', ['2026-11-03 1500', '2026-12-03 1200', '2027-01-23 1200']],
    ['a later charge', '2026-12-03', ['2026-11-03 1200', '2026-12-03 1500', '2027-01-23 1500']],
  ])('saves both from %s', async (_name, date, expected) => {
    // #given
    await addFirstCharge('2026-11-03')
    await generateRecurringExpenses(db, '2026-12-24')

    // #when
    const opened = await chargeOn(date)
    await editExpense(db, userId, opened, edited(opened, 23))
    await generateRecurringExpenses(db, '2027-01-31')

    // #then
    expect(await shown()).toEqual(expected)
  })

  it.each(['2026-11-03', '2026-12-03'])('takes both back with one undo, from %s', async (date) => {
    // #given
    await addFirstCharge('2026-11-03')
    await generateRecurringExpenses(db, '2026-12-24')
    const opened = await chargeOn(date)
    const edit = await editExpense(db, userId, opened, edited(opened, 23))

    // #when
    await edit.undo()
    await generateRecurringExpenses(db, '2027-01-31')

    // #then
    expect(await shown()).toEqual(['2026-11-03 1200', '2026-12-03 1200', '2027-01-03 1200'])
  })

  it('saves neither when the day is refused', async () => {
    const first = await charge(await addFirstCharge('2026-12-03'))
    await expect(editExpense(db, userId, first, edited(first, 31))).rejects.toThrow(
      'Choose a day from 1 to 28.',
    )
    expect(await shown()).toEqual(['2026-12-03 1200'])
  })
})

describe('getMonthlySeries', () => {
  it('gives the day of the series and the date of its last charge', async () => {
    // #given
    await addFirstCharge('2026-10-31')
    await generateRecurringExpenses(db, '2026-12-24')

    // #then
    expect(await getMonthlySeries(db, userId, await chargeOn('2026-10-31'))).toEqual({
      day: 31,
      lastDate: '2026-11-30',
    })
  })

  it('counts a last charge that the person removed, because its month has had one', async () => {
    // #given
    const first = await addFirstCharge('2026-11-03')
    await generateRecurringExpenses(db, '2026-12-24')
    await removeExpense(db, userId, await chargeOn('2026-12-03'))
    await changeRecurrenceDay(db, userId, await charge(first), 23)

    // #then
    expect(await getMonthlySeries(db, userId, await charge(first))).toEqual({
      day: 23,
      lastDate: '2026-12-03',
    })
  })

  it('gives the date of the first charge when it is the only one', async () => {
    const first = await charge(await addFirstCharge('2026-12-03'))
    expect(await getMonthlySeries(db, userId, first)).toEqual({ day: 3, lastDate: '2026-12-03' })
  })

  it.each(['annual', null] as const)('is null in a panel with %s charges', async (type) => {
    const first = await charge(await addFirstCharge('2026-12-03', type))
    expect(await getMonthlySeries(db, userId, first)).toBeNull()
  })

  it('is null once the series was stopped', async () => {
    // #given
    const first = await addFirstCharge('2026-11-03')
    await generateRecurringExpenses(db, '2026-12-24')
    await removeRecurringSeries(db, userId, await chargeOn('2026-12-03'))

    // #then
    expect(await getMonthlySeries(db, userId, await charge(first))).toBeNull()
  })
})

describe('a receipt that another device put on a charge that isn’t here', () => {
  async function receiveReceipt(expenseKey: string): Promise<void> {
    const now = '2026-12-24T12:00:00.000Z'
    await db.execute(
      `INSERT INTO receipts (id, expense_key, content_type, byte_size, created_at, updated_at)
       VALUES ('receipt', ?, 'image/jpeg', 100, ?, ?)`,
      [expenseKey, now, now],
    )
  }

  const inReview = async (): Promise<string[]> =>
    (await getUnlinkedReceipts(db)).map((receipt) => receipt.id)

  it.each([
    ['2026-12-03', '2027-01-03'],
    ['2026-12-31', '2027-02-28'],
  ])('waits for its charge in a series from %s that comes to %s', async (start, date) => {
    // #given
    const first = await addFirstCharge(start)

    // #when
    await receiveReceipt(`${first}:${date}`)

    // #then
    expect(await inReview()).toEqual([])
  })

  it('is in review once the series moved to another day', async () => {
    // #given
    const first = await addFirstCharge('2026-12-03')
    await receiveReceipt(`${first}:2027-01-03`)

    // #when
    await changeRecurrenceDay(db, userId, await charge(first), 23)

    // #then
    expect(await inReview()).toEqual(['receipt'])
  })
})
