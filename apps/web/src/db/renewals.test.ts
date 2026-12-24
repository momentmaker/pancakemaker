import { describe, it, expect, beforeEach } from 'vitest'
import { createTestDatabase } from '@pancakemaker/ledger/test-db'
import { runMigrations } from '@pancakemaker/ledger/migrations'
import {
  createUser,
  createRoute,
  createPanel,
  createCategory,
  createExpense,
  updateExpense,
  softDeleteExpense,
  type ExpenseRow,
} from '@pancakemaker/ledger/queries'
import { generateRecurringExpenses } from '@pancakemaker/ledger/recurring-generator'
import {
  getChargesOfYear,
  getRenewalRadar,
  getRunningSeries,
  getYearPriceChanges,
  selectComingUp,
  type UpcomingCharge,
} from './renewals.js'
import type { Database } from '@pancakemaker/ledger/interface'

describe('getRenewalRadar', () => {
  let db: Database
  let monthlyPanelId: string
  let annualPanelId: string
  let dailyPanelId: string
  let categoryId: string

  beforeEach(async () => {
    db = createTestDatabase()
    await runMigrations(db)
    const user = await createUser(db, 'test@example.com', 'USD')
    const route = await createRoute(db, user.id, 'personal')
    monthlyPanelId = (await createPanel(db, route.id, 'Monthly', 'USD', 1, 'monthly')).id
    annualPanelId = (await createPanel(db, route.id, 'Annual', 'USD', 2, 'annual')).id
    dailyPanelId = (await createPanel(db, route.id, 'Daily', 'USD', 0)).id
    categoryId = (await createCategory(db, route.id, 'Bills', '#ff0000', 0)).id
  })

  async function addSeries(
    panelId: string,
    date: string,
    amount: number,
    description: string,
  ): Promise<ExpenseRow> {
    return createExpense(db, { panelId, categoryId, amount, currency: 'USD', date, description })
  }

  async function copyOn(date: string): Promise<ExpenseRow> {
    const rows = await db.query<ExpenseRow>(
      'SELECT * FROM expenses WHERE date = ? AND source_expense_id IS NOT NULL',
      [date],
    )
    return rows[0]
  }

  it('lists the next charge of a monthly series with days until it', async () => {
    // #given
    await addSeries(monthlyPanelId, '2026-09-01', 150000, 'Rent')
    await generateRecurringExpenses(db, '2026-11-27')

    // #when
    const radar = await getRenewalRadar(db, '2026-11-27', 30)

    // #then
    expect(
      radar.upcoming.map((u) => ({ name: u.name, nextDate: u.nextDate, days: u.daysUntil })),
    ).toEqual([{ name: 'Rent', nextDate: '2026-12-01', days: 4 }])
  })

  it('sorts upcoming charges by date and leaves out charges beyond the window', async () => {
    // #given
    await addSeries(monthlyPanelId, '2026-11-15', 1799, 'Netflix')
    await addSeries(monthlyPanelId, '2026-11-01', 150000, 'Rent')
    await addSeries(annualPanelId, '2026-03-10', 8900, 'Domain')
    await generateRecurringExpenses(db, '2026-11-27')

    // #when
    const radar = await getRenewalRadar(db, '2026-11-27', 30)

    // #then
    expect(radar.upcoming.map((u) => u.name)).toEqual(['Rent', 'Netflix'])
  })

  it('includes an annual charge once the window reaches it', async () => {
    // #given
    await addSeries(annualPanelId, '2026-01-10', 8900, 'Domain')
    await generateRecurringExpenses(db, '2026-11-27')

    // #when
    const radar = await getRenewalRadar(db, '2026-11-27', 60)

    // #then
    expect(radar.upcoming.map((u) => [u.name, u.nextDate, u.recurrenceType])).toEqual([
      ['Domain', '2027-01-10', 'annual'],
    ])
  })

  it('uses the latest price for the next charge and flags the change', async () => {
    // #given
    await addSeries(monthlyPanelId, '2026-08-14', 1549, 'Netflix')
    await generateRecurringExpenses(db, '2026-10-20')
    await updateExpense(db, (await copyOn('2026-10-14')).id, { amount: 1799 })
    await generateRecurringExpenses(db, '2026-11-27')

    // #when
    const [netflix] = (await getRenewalRadar(db, '2026-11-27', 30)).upcoming

    // #then
    expect({ amount: netflix.amount, priceChange: netflix.priceChange }).toEqual({
      amount: 1799,
      priceChange: { from: 1549, to: 1799, since: '2026-10-14' },
    })
  })

  it('does not flag a price change for a steady series', async () => {
    // #given
    await addSeries(monthlyPanelId, '2026-08-14', 1549, 'Netflix')
    await generateRecurringExpenses(db, '2026-11-27')

    // #when
    const [netflix] = (await getRenewalRadar(db, '2026-11-27', 30)).upcoming

    // #then
    expect(netflix.priceChange).toBeNull()
  })

  it('counts every charge in the window toward its total', async () => {
    // #given
    await addSeries(monthlyPanelId, '2026-11-01', 150000, 'Rent')
    await generateRecurringExpenses(db, '2026-11-27')

    // #when
    const [rent] = (await getRenewalRadar(db, '2026-11-27', 90)).upcoming

    // #then
    expect({ count: rent.chargesInWindow, total: rent.totalInWindow }).toEqual({
      count: 3,
      total: 450000,
    })
  })

  it('moves a stopped series from upcoming to recently ended', async () => {
    // #given
    const original = await addSeries(monthlyPanelId, '2026-08-01', 1200, 'Gym')
    await generateRecurringExpenses(db, '2026-11-27')
    await updateExpense(db, original.id, { recurrenceEndDate: '2026-11-15' })

    // #when
    const radar = await getRenewalRadar(db, '2026-11-27', 30)

    // #then
    expect({
      upcoming: radar.upcoming.map((u) => u.name),
      ended: radar.ended.map((e) => [e.name, e.endDate]),
    }).toEqual({ upcoming: [], ended: [['Gym', '2026-11-15']] })
  })

  it('ignores expenses in panels that do not repeat', async () => {
    // #given
    await addSeries(dailyPanelId, '2026-11-20', 450, 'Coffee')

    // #when
    const radar = await getRenewalRadar(db, '2026-11-27', 30)

    // #then
    expect(radar.upcoming).toEqual([])
  })

  it('ignores a series whose original was deleted', async () => {
    // #given
    const original = await addSeries(monthlyPanelId, '2026-11-01', 150000, 'Rent')
    await softDeleteExpense(db, original.id)

    // #when
    const radar = await getRenewalRadar(db, '2026-11-27', 30)

    // #then
    expect(radar.upcoming).toEqual([])
  })

  it('falls back to the category name when the series has no description', async () => {
    // #given
    await createExpense(db, {
      panelId: monthlyPanelId,
      categoryId,
      amount: 5000,
      currency: 'USD',
      date: '2026-11-03',
    })

    // #when
    const [item] = (await getRenewalRadar(db, '2026-11-27', 30)).upcoming

    // #then
    expect(item.name).toBe('Bills')
  })
})

describe('selectComingUp', () => {
  function charge(name: string, daysUntil: number, recurrenceType: 'monthly' | 'annual') {
    return { name, daysUntil, recurrenceType } as unknown as UpcomingCharge
  }

  it('keeps charges due within 30 days', () => {
    const picked = selectComingUp([charge('Rent', 4, 'monthly'), charge('Gym', 45, 'monthly')])
    expect(picked.map((c) => c.name)).toEqual(['Rent'])
  })

  it('gives annual charges an early warning up to 60 days out', () => {
    const picked = selectComingUp([charge('Domain', 50, 'annual'), charge('Car', 75, 'annual')])
    expect(picked.map((c) => c.name)).toEqual(['Domain'])
  })

  it('shows at most five charges', () => {
    const many = Array.from({ length: 8 }, (_, i) => charge(`S${i}`, i, 'monthly'))
    expect(selectComingUp(many)).toHaveLength(5)
  })
})

describe('the recurring charges of a year', () => {
  let db: Database
  let routeIds: [string, string]
  let categoryId: string
  let panels: Record<'monthly' | 'annual', string>

  beforeEach(async () => {
    db = createTestDatabase()
    await runMigrations(db)
    const user = await createUser(db, 'test@example.com', 'USD')
    const route = await createRoute(db, user.id, 'personal')
    routeIds = [route.id, route.id]
    panels = {
      monthly: (await createPanel(db, route.id, 'Monthly', 'USD', 1, 'monthly')).id,
      annual: (await createPanel(db, route.id, 'Annual', 'USD', 2, 'annual')).id,
    }
    categoryId = (await createCategory(db, route.id, 'Bills', '#ff0000', 0)).id
  })

  async function addSeries(
    type: 'monthly' | 'annual',
    date: string,
    until: string,
    description = 'Example Hosting',
  ): Promise<string> {
    const place = { panelId: panels[type], categoryId, currency: 'USD' }
    const { id } = await createExpense(db, { ...place, amount: 1000, date, description })
    await generateRecurringExpenses(db, until)
    return id
  }

  async function pay(amount: number, date: string): Promise<void> {
    const [{ id }] = await db.query<{ id: string }>('SELECT id FROM expenses WHERE date = ?', [
      date,
    ])
    await updateExpense(db, id, { amount })
  }

  describe('getYearPriceChanges', () => {
    const pricesOf = async (year: string): Promise<unknown[]> =>
      (await getYearPriceChanges(db, routeIds, year)).map(({ from, to, since, perYear }) => ({
        from,
        to,
        since,
        perYear,
      }))

    it('compares the last price of the year with the last one before it', async () => {
      // #given
      await addSeries('monthly', '2025-10-05', '2026-03-10')
      await pay(1200, '2025-12-05')
      for (const date of ['2026-01-05', '2026-02-05', '2026-03-05']) await pay(1500, date)

      // #then
      expect(await pricesOf('2026')).toEqual([
        { from: 1200, to: 1500, since: '2026-01-05', perYear: 3600 },
      ])
    })

    it('shows two changes in a year as one', async () => {
      // #given
      await addSeries('monthly', '2025-12-05', '2026-03-10')
      await pay(1100, '2026-01-05')
      await pay(1100, '2026-02-05')
      await pay(900, '2026-03-05')

      // #then
      expect(await pricesOf('2026')).toEqual([
        { from: 1000, to: 900, since: '2026-03-05', perYear: -1200 },
      ])
    })

    it('uses the first price of a series that started in the year', async () => {
      await addSeries('monthly', '2026-01-05', '2026-03-10')
      await pay(1300, '2026-03-05')
      expect(await pricesOf('2026')).toEqual([
        { from: 1000, to: 1300, since: '2026-03-05', perYear: 3600 },
      ])
    })

    it('counts an annual charge once a year', async () => {
      await addSeries('annual', '2025-05-10', '2026-06-01')
      await pay(1250, '2026-05-10')
      expect(await pricesOf('2026')).toEqual([
        { from: 1000, to: 1250, since: '2026-05-10', perYear: 250 },
      ])
    })

    it('leaves out what has the same price, was removed, or was stopped', async () => {
      // #given
      await addSeries('monthly', '2025-12-05', '2026-02-10')
      await pay(1500, '2026-02-05')
      const [{ id }] = await db.query<{ id: string }>(
        "SELECT id FROM expenses WHERE date = '2026-02-05'",
      )
      await softDeleteExpense(db, id)
      const stopped = await addSeries('monthly', '2025-12-07', '2026-02-10')
      await pay(1500, '2026-02-07')
      await db.execute("UPDATE expenses SET recurrence_end_date = '2026-02-07' WHERE id = ?", [
        stopped,
      ])

      // #then
      expect(await pricesOf('2026')).toEqual([])
    })
  })

  it('lists the running series with their first day', async () => {
    // #given
    await addSeries('monthly', '2025-10-05', '2026-01-10')
    await addSeries('annual', '2024-05-10', '2026-01-10', 'Example Domain')
    const stopped = await addSeries('monthly', '2025-11-07', '2026-01-10', 'Gym')
    await db.execute("UPDATE expenses SET recurrence_end_date = '2025-12-31' WHERE id = ?", [
      stopped,
    ])

    // #then
    const running = await getRunningSeries(db, routeIds)
    expect(running.sort((a, b) => a.since.localeCompare(b.since))).toEqual([
      { name: 'Example Domain', since: '2024-05-10' },
      { name: 'Example Hosting', since: '2025-10-05' },
    ])
    expect(await getRunningSeries(db, ['other', 'other'])).toEqual([])
  })

  describe('getChargesOfYear', () => {
    const chargesOf = async (year: string): Promise<unknown[]> =>
      (await getChargesOfYear(db, routeIds, year)).map(({ charges, total }) => ({ charges, total }))

    it('counts twelve charges of a monthly series at its latest price', async () => {
      await addSeries('monthly', '2026-10-31', '2026-12-24')
      await pay(1500, '2026-11-30')
      expect(await chargesOf('2027')).toEqual([{ charges: 12, total: 18000 }])
    })

    it('counts twelve as well after a move to another day', async () => {
      const id = await addSeries('monthly', '2026-10-03', '2026-12-24')
      await updateExpense(db, id, { recurrenceDay: 23 })
      expect(await chargesOf('2027')).toEqual([{ charges: 12, total: 12000 }])
    })

    it('counts an annual series once', async () => {
      await addSeries('annual', '2024-02-29', '2026-12-24')
      expect(await chargesOf('2027')).toEqual([{ charges: 1, total: 1000 }])
    })

    it.each([
      ['2027-03-10', [{ charges: 3, total: 3000 }]],
      ['2026-12-31', []],
    ])('stops with a series that ends on %s', async (end, expected) => {
      const id = await addSeries('monthly', '2026-10-05', '2026-12-24')
      await db.execute('UPDATE expenses SET recurrence_end_date = ? WHERE id = ?', [end, id])
      expect(await chargesOf('2027')).toEqual(expected)
    })

    it('doesn’t count the first charge, which is there already', async () => {
      await addSeries('annual', '2026-03-05', '2026-12-24')
      expect(await chargesOf('2026')).toEqual([])
    })

    it('leaves out other routes', async () => {
      await addSeries('annual', '2026-05-10', '2026-12-24')
      expect(await getChargesOfYear(db, routeIds, '2027')).toHaveLength(1)
      expect(await getChargesOfYear(db, ['other', 'other'], '2027')).toEqual([])
    })
  })
})
