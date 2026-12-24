import { screen, cleanup, fireEvent, within } from '@testing-library/react'
import { Routes, Route } from 'react-router-dom'
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { renderWithProviders, setupTestDb, getTestDb } from '../test-utils.js'
import {
  createExpense,
  createPanel,
  getCategoriesByRoute,
  getPanelsByRoute,
} from '@pancakemaker/ledger/queries'
import { YearView } from './YearView.js'

afterEach(cleanup)

describe('YearView', () => {
  beforeEach(async () => {
    const { db, state } = await setupTestDb()
    const [panel] = await getPanelsByRoute(db, state.personalRouteId)
    const [category] = await getCategoriesByRoute(db, state.personalRouteId)
    for (const [amount, date] of [
      [1500, '2025-03-01'],
      [1000, '2024-05-01'],
    ] as const) {
      await createExpense(db, {
        panelId: panel.id,
        categoryId: category.id,
        amount,
        currency: 'USD',
        date,
      })
    }
  })

  function renderYear(year: string) {
    getTestDb()
    return renderWithProviders(
      <Routes>
        <Route path="/year/:year" element={<YearView />} />
      </Routes>,
      `/year/${year}`,
    )
  }

  it("shows the year's total and the change from the year before", async () => {
    renderYear('2025')
    expect(await screen.findByText('+50% vs 2024')).toBeTruthy()
  })

  describe('compared with another year', () => {
    async function spend(
      date: string,
      { route = 'personal', amount = 1000, name = 'Corner Cafe' } = {},
    ): Promise<void> {
      const { db, state } = getTestDb()
      const routeId = route === 'personal' ? state.personalRouteId : state.businessRouteId
      const [panel] = await getPanelsByRoute(db, routeId)
      const [category] = await getCategoriesByRoute(db, routeId)
      const place = { panelId: panel.id, categoryId: category.id }
      await createExpense(db, { ...place, amount, currency: 'USD', date, description: name })
    }

    async function spendEachMonth(year: string, months: number, amount = 1000): Promise<void> {
      for (let month = 1; month <= months; month++) {
        await spend(`${year}-${String(month).padStart(2, '0')}-10`, { route: 'business', amount })
      }
    }

    const picker = () => screen.findByLabelText<HTMLSelectElement>('Compared with')

    it('starts on the last earlier year and offers all the others', async () => {
      // #given
      await spend('2021-01-10')
      await spend('2026-01-10')

      // #when
      renderYear('2025')

      // #then
      const select = await picker()
      expect([...select.options].map(({ value }) => value)).toEqual(['2024', '2021'])
      expect(select.value).toBe('2024')
    })

    it('compares with the chosen year', async () => {
      // #given
      await spend('2021-01-10', { amount: 3000 })
      renderYear('2025')

      // #when
      fireEvent.change(await picker(), { target: { value: '2021' } })

      // #then
      expect(await screen.findByText('-50% vs 2021')).toBeTruthy()
    })

    it('goes past a year without expenses', async () => {
      await spend('2021-01-10', { amount: 3000 })
      await spend('2023-01-10')
      renderYear('2023')
      expect(await screen.findByText('-67% vs 2021')).toBeTruthy()
    })

    it.each([
      ['2021', '-50% vs 2021'],
      ['2025', '+50% vs 2024'],
      ['2020', '+50% vs 2024'],
      ['x', '+50% vs 2024'],
    ])('reads %s from the address', async (year, text) => {
      await spend('2021-01-10', { amount: 3000 })
      renderYear(`2025?vs=${year}`)
      expect(await screen.findByText(text)).toBeTruthy()
    })

    it('shows no picker when there is only one year to choose', async () => {
      renderYear('2025')
      await screen.findByText('+50% vs 2024')
      expect(screen.queryByLabelText('Compared with')).toBeNull()
    })

    it('leaves out a route that one year has too few months of, and says so', async () => {
      // #given
      await spendEachMonth('2024', 12)
      await spendEachMonth('2025', 5)

      // #when
      renderYear('2025')

      // #then
      expect(
        await screen.findByText(
          'Business isn’t compared, because 2025 has expenses in only 5 months.',
        ),
      ).toBeTruthy()
      expect(screen.getByText('Personal +50% vs 2024')).toBeTruthy()
    })

    it('can show only the route that is compared', async () => {
      // #given
      await spendEachMonth('2025', 3)
      renderYear('2025')
      expect(
        await screen.findByText('Business isn’t compared, because 2024 has no expenses there.'),
      ).toBeTruthy()

      // #when
      fireEvent.click(screen.getByRole('button', { name: 'Show only Personal' }))

      // #then
      expect(await screen.findByText('+50% vs 2024')).toBeTruthy()
      expect(screen.queryByText(/isn’t compared/)).toBeNull()
    })

    it('says when the earlier year was the first and started late', async () => {
      renderYear('2025')
      expect(
        await screen.findByText('Personal was first logged in May 2024, so that year is shorter.'),
      ).toBeTruthy()
    })

    it('doesn’t say so about a year that isn’t the first', async () => {
      await spend('2023-04-01')
      renderYear('2025')
      await screen.findByText('+50% vs 2024')
      expect(screen.queryByText(/was first logged/)).toBeNull()
    })

    it('shows what changed, only for a route that is compared', async () => {
      await spendEachMonth('2025', 3)
      renderYear('2025')
      const changes = (await screen.findByRole('heading', { name: 'What changed' })).parentElement!
      expect(within(changes).getAllByRole('group')).toHaveLength(1)
      expect(within(changes).getAllByText('+$5.00').length).toBeGreaterThan(0)
    })

    it('doesn’t call a year the same when its categories can’t be converted', async () => {
      const { db } = getTestDb()
      await db.execute("UPDATE expenses SET currency = 'XYZ'")
      renderYear('2025')
      expect(await screen.findByText(/because of a currency without a rate/)).toBeTruthy()
      expect(screen.queryByText('What changed')).toBeNull()
    })

    it('shows no changes when nothing can be compared', async () => {
      await spendEachMonth('2023', 12)
      renderYear('2025?scope=business')
      await screen.findByText('No expenses logged for this year.')
      expect(screen.queryByText('What changed')).toBeNull()
    })

    it('shows the other year next to each month', async () => {
      renderYear('2025')
      expect(await screen.findByRole('button', { name: 'May, $0.00, 2024: $10.00' })).toBeTruthy()
    })
  })

  describe('recurring charges', () => {
    const thisYear = new Date().getFullYear()

    beforeEach(async () => {
      const { db, state } = getTestDb()
      const panel = await createPanel(db, state.personalRouteId, 'Bills', 'USD', 9, 'annual')
      const [category] = await getCategoriesByRoute(db, state.personalRouteId)
      const add = (date: string, amount: number, sourceExpenseId?: string) =>
        createExpense(db, {
          panelId: panel.id,
          categoryId: category.id,
          amount,
          currency: 'USD',
          date,
          description: 'Example Domain',
          sourceExpenseId,
        })
      const first = await add(`${thisYear - 1}-01-01`, 1000)
      await add(`${thisYear}-01-01`, 1200, first.id)
    })

    it('shows what the next year starts at on the page of the running year', async () => {
      renderYear(String(thisYear))
      expect(
        await screen.findByRole('heading', { name: `${thisYear + 1} starts at $12.00` }),
      ).toBeTruthy()
    })

    it('doesn’t on the page of another year', async () => {
      renderYear(String(thisYear - 1))
      await screen.findByRole('heading', { name: 'Spending by month' })
      expect(screen.queryByText(/starts at/)).toBeNull()
    })

    it('shows the price changes of the year', async () => {
      renderYear(String(thisYear))
      const heading = await screen.findByRole('heading', { name: 'Price changes' })
      expect(within(heading.parentElement!).getByText('+$2.00 a year')).toBeTruthy()
    })
  })

  it('leads to closing the year', async () => {
    renderYear('2025')
    const link = await screen.findByRole('link', { name: /^Close 2025/ })
    expect(link.getAttribute('href')).toBe('/year/2025/close')
  })

  it('counts the no-spend days of a finished year', async () => {
    renderYear('2025')
    expect(await screen.findByText('364')).toBeTruthy()
  })
})
