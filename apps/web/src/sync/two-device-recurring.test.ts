import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  getEditableExpense,
  editExpense,
  removeExpense,
  type EditableExpense,
} from '../db/expense-actions.js'
import { deleteGroup } from '../db/group-deletes.js'
import { tagExpense } from '../db/lenses.js'
import { createCategory, logSyncEntry, type ExpenseRow } from '../db/queries.js'
import { generateRecurringExpenses } from '../db/recurring-generator.js'
import { saveNewExpense } from '../db/save-expense.js'
import {
  nextMoment,
  setUpFakeServer,
  signedInDevice,
  sync,
  USER,
  type Device,
} from './test-devices.js'

const TODAY = '2026-12-22'

async function deviceWithSeries(): Promise<{ laptop: Device; bills: string; food: string }> {
  const laptop = await signedInDevice()
  const [panel] = await laptop.db.query<{ id: string; route_id: string }>(
    `SELECT p.id, p.route_id FROM panels p JOIN routes r ON r.id = p.route_id
     WHERE r.type = 'personal' AND p.recurrence_type = 'monthly'`,
  )
  const add = async (name: string): Promise<string> => {
    const category = await createCategory(laptop.db, panel.route_id, name, '#fff', 50)
    await logSyncEntry(laptop.db, USER.id, 'categories', category.id, 'create', { ...category })
    return category.id
  }
  const bills = await add('Bills')
  const food = await add('Food')
  await saveNewExpense(laptop.db, USER.id, {
    panelId: panel.id,
    categoryId: bills,
    amount: 5000,
    currency: 'USD',
    date: '2026-10-05',
    description: 'power',
    isRecurring: true,
    recurrenceType: 'monthly',
    recurrenceDay: 5,
  })
  await generateRecurringExpenses(laptop.db, TODAY)
  await sync(laptop)
  return { laptop, bills, food }
}

async function occurrence(device: Device, date: string): Promise<EditableExpense> {
  const [row] = await device.db.query<ExpenseRow>(
    'SELECT * FROM expenses WHERE date = ? AND source_expense_id IS NOT NULL',
    [date],
  )
  return (await getEditableExpense(device.db, USER.id, row.id))!
}

async function charges(device: Device): Promise<string[]> {
  await generateRecurringExpenses(device.db, TODAY)
  const rows = await device.db.query<ExpenseRow>(
    'SELECT * FROM expenses WHERE deleted_at IS NULL ORDER BY date',
  )
  return rows.map((row) => `${row.date} ${row.amount}`)
}

beforeEach(() => {
  setUpFakeServer()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('occurrences of a recurring series on a new device', () => {
  it('shows the amount one occurrence was changed to', async () => {
    // #given
    const { laptop } = await deviceWithSeries()
    const november = await occurrence(laptop, '2026-11-05')
    await editExpense(laptop.db, USER.id, november, {
      panelId: november.panel_id,
      categoryId: november.category_id,
      amount: 7300,
      date: november.date,
      description: 'power',
    })
    await sync(laptop)

    // #when
    const phone = await signedInDevice()

    // #then
    expect(await charges(phone)).toEqual(['2026-10-05 5000', '2026-11-05 7300', '2026-12-05 5000'])
    expect(await charges(phone)).toEqual(await charges(laptop))
  })

  it('leaves out an occurrence that was deleted', async () => {
    // #given
    const { laptop } = await deviceWithSeries()
    await removeExpense(laptop.db, USER.id, await occurrence(laptop, '2026-11-05'))
    await sync(laptop)

    // #when
    const phone = await signedInDevice()

    // #then
    expect(await charges(phone)).toEqual(['2026-10-05 5000', '2026-12-05 5000'])
  })

  it('shows an occurrence whose delete was undone', async () => {
    // #given
    const { laptop } = await deviceWithSeries()
    const { undo } = await removeExpense(laptop.db, USER.id, await occurrence(laptop, '2026-11-05'))
    await undo()
    await sync(laptop)

    // #when
    const phone = await signedInDevice()

    // #then
    expect(await charges(phone)).toEqual(['2026-10-05 5000', '2026-11-05 5000', '2026-12-05 5000'])
  })

  it('shows a tag added to one occurrence', async () => {
    // #given
    const { laptop } = await deviceWithSeries()
    const november = await occurrence(laptop, '2026-11-05')
    await tagExpense(laptop.db, USER.id, november.id, ['winter'])
    await sync(laptop)

    // #when
    const phone = await signedInDevice()

    // #then
    expect(await phone.db.query('SELECT expense_id FROM expense_tags')).toEqual([
      { expense_id: november.id },
    ])
  })
})

describe('occurrences generated on two devices', () => {
  it('keeps an edit when another device generates the same occurrence later', async () => {
    // #given
    const { laptop } = await deviceWithSeries()
    const phone = await signedInDevice()
    await phone.db.execute('DELETE FROM expenses WHERE source_expense_id IS NOT NULL')
    const november = await occurrence(laptop, '2026-11-05')
    await editExpense(laptop.db, USER.id, november, {
      panelId: november.panel_id,
      categoryId: november.category_id,
      amount: 7300,
      date: november.date,
      description: 'power',
    })
    await sync(laptop)
    await nextMoment()

    // #when
    await generateRecurringExpenses(phone.db, TODAY)
    await sync(phone)
    await sync(laptop)

    // #then
    const expected = ['2026-10-05 5000', '2026-11-05 7300', '2026-12-05 5000']
    expect(await charges(laptop)).toEqual(expected)
    expect(await charges(phone)).toEqual(expected)
  })

  it.each(['laptop', 'phone'])(
    'agrees on the price when the %s generated a new month first',
    async (first) => {
      // #given
      const { laptop } = await deviceWithSeries()
      const phone = await signedInDevice()
      const december = await occurrence(laptop, '2026-12-05')
      await editExpense(laptop.db, USER.id, december, {
        panelId: december.panel_id,
        categoryId: december.category_id,
        amount: 7300,
        date: december.date,
        description: 'power',
      })
      await sync(laptop)

      // #when
      const order = first === 'laptop' ? [laptop, phone] : [phone, laptop]
      for (const device of order) {
        await generateRecurringExpenses(device.db, '2027-01-22')
        await nextMoment()
      }
      for (const device of [laptop, phone, laptop]) await sync(device)
      const tablet = await signedInDevice()

      // #then
      const january = first === 'laptop' ? 7300 : 5000
      const expected = [
        '2026-10-05 5000',
        '2026-11-05 5000',
        '2026-12-05 7300',
        `2027-01-05 ${january}`,
      ]
      expect(await charges(laptop)).toEqual(expected)
      expect(await charges(phone)).toEqual(expected)
      expect(await charges(tablet)).toEqual(expected)
    },
  )

  it('repairs an occurrence that missed an edit on an older version', async () => {
    // #given
    const { laptop } = await deviceWithSeries()
    const phone = await signedInDevice()
    const november = await occurrence(laptop, '2026-11-05')
    const later = new Date(Date.parse(november.created_at) + 1000).toISOString()
    await laptop.db.execute('UPDATE expenses SET amount = 7300, updated_at = ? WHERE id = ?', [
      later,
      november.id,
    ])
    const [edited] = await laptop.db.query<ExpenseRow>('SELECT * FROM expenses WHERE id = ?', [
      november.id,
    ])
    await logSyncEntry(laptop.db, USER.id, 'expenses', november.id, 'create', {
      ...edited,
      generated: true,
    })

    // #when
    await sync(laptop)
    await sync(phone)

    // #then
    expect(await charges(phone)).toEqual(['2026-10-05 5000', '2026-11-05 7300', '2026-12-05 5000'])
  })

  it('does not bring back a series deleted with its category', async () => {
    // #given
    const { laptop, bills } = await deviceWithSeries()
    const phone = await signedInDevice()
    await deleteGroup(laptop.db, USER.id, 'categories', bills)
    await sync(laptop)
    await nextMoment()

    // #when
    await generateRecurringExpenses(phone.db, '2027-01-22')
    await sync(phone)
    await sync(laptop)

    // #then
    expect(await charges(laptop)).toEqual([])
    expect(await charges(phone)).toEqual([])
    expect(await laptop.db.query('SELECT id FROM categories WHERE id = ?', [bills])).toEqual([])
  })

  it('agrees where a series is when its category was deleted elsewhere first', async () => {
    // #given
    const laptop = await signedInDevice()
    const phone = await signedInDevice()
    const [place] = await laptop.db.query<{ panel: string; from: string; to: string }>(
      `SELECT p.id AS panel, MIN(c.id) AS "from", MAX(c.id) AS "to"
       FROM panels p JOIN categories c ON c.route_id = p.route_id
       WHERE p.recurrence_type = 'monthly' GROUP BY p.id LIMIT 1`,
    )
    await deleteGroup(laptop.db, USER.id, 'categories', place.from, place.to)
    await sync(laptop)
    await nextMoment()

    // #when
    await saveNewExpense(phone.db, USER.id, {
      panelId: place.panel,
      categoryId: place.from,
      amount: 5000,
      currency: 'USD',
      date: '2026-10-05',
    })
    await generateRecurringExpenses(phone.db, TODAY)
    await sync(phone)
    await sync(laptop)

    // #then
    const places = (device: Device): Promise<unknown[]> =>
      device.db.query('SELECT date, category_id FROM expenses ORDER BY date')
    expect(await places(phone)).toEqual(await places(laptop))
  })

  it('does not add a second charge for a date that has one under an older ID', async () => {
    // #given
    const { laptop } = await deviceWithSeries()
    const phone = await signedInDevice()
    await phone.db.execute(
      "UPDATE expenses SET id = 'older-id' WHERE date = '2026-11-05' AND source_expense_id IS NOT NULL",
    )

    // #when
    await sync(laptop)
    await sync(phone)

    // #then
    expect(await charges(phone)).toEqual(['2026-10-05 5000', '2026-11-05 5000', '2026-12-05 5000'])
  })
})

describe('an occurrence deleted together with its category', () => {
  it('stays deleted while its series continues in another category', async () => {
    // #given
    const { laptop, food } = await deviceWithSeries()
    const phone = await signedInDevice()
    await charges(phone)
    const december = await occurrence(laptop, '2026-12-05')
    await editExpense(laptop.db, USER.id, december, {
      panelId: december.panel_id,
      categoryId: food,
      amount: december.amount,
      date: december.date,
      description: 'power',
    })

    // #when
    await deleteGroup(laptop.db, USER.id, 'categories', food)
    await sync(laptop)
    await nextMoment()
    await sync(phone)
    const tablet = await signedInDevice()

    // #then
    const expected = ['2026-10-05 5000', '2026-11-05 5000']
    expect(await charges(laptop)).toEqual(expected)
    expect(await charges(phone)).toEqual(expected)
    expect(await charges(tablet)).toEqual(expected)
  })

  it('stays deleted with its series when another device moved the first charge', async () => {
    // #given
    const { laptop, bills, food } = await deviceWithSeries()
    const phone = await signedInDevice()
    await deleteGroup(laptop.db, USER.id, 'categories', bills)
    const [root] = await phone.db.query<ExpenseRow>(
      'SELECT * FROM expenses WHERE source_expense_id IS NULL',
    )
    await editExpense(phone.db, USER.id, (await getEditableExpense(phone.db, USER.id, root.id))!, {
      panelId: root.panel_id,
      categoryId: food,
      amount: root.amount,
      date: root.date,
      description: 'power',
    })

    // #when
    await sync(laptop)
    await nextMoment()
    await sync(phone)
    await sync(laptop)

    // #then
    expect(await charges(laptop)).toEqual([])
    expect(await charges(phone)).toEqual([])
  })
})
