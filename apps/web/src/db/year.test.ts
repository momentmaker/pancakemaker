import { describe, it, expect, beforeEach } from 'vitest'
import { createTestDatabase } from '@pancakemaker/ledger/test-db'
import { runMigrations } from '@pancakemaker/ledger/migrations'
import { seedDefaultData } from '@pancakemaker/ledger/seed'
import { OUT_OF_SERIES } from '@pancakemaker/ledger/series-rules'
import {
  createExpense,
  getCategoriesByRoute,
  getPanelsByRoute,
  softDeleteExpense,
} from '@pancakemaker/ledger/queries'
import {
  getExpenseYears,
  getFirstMonths,
  getYearDailyTotals,
  getYearCategoryTotals,
  getYearExpensePeaks,
  getYearExpenses,
} from './year.js'
import type { Database } from '@pancakemaker/ledger/interface'

let db: Database
let personalRouteId: string
let businessRouteId: string

beforeEach(async () => {
  db = createTestDatabase()
  await runMigrations(db)
  const seed = await seedDefaultData(db, 'me@example.com')
  personalRouteId = seed.personalRouteId
  businessRouteId = seed.businessRouteId
})

async function spend(
  routeId: string,
  categoryName: string,
  amount: number,
  date: string,
  currency = 'USD',
) {
  const [panel] = await getPanelsByRoute(db, routeId)
  const category = (await getCategoriesByRoute(db, routeId)).find((c) => c.name === categoryName)!
  return createExpense(db, {
    panelId: panel.id,
    categoryId: category.id,
    amount,
    currency,
    date,
  })
}

describe('getYearDailyTotals', () => {
  it('sums each day across both routes, only for that year', async () => {
    // #given
    await spend(personalRouteId, 'Meals', 500, '2026-03-02')
    await spend(businessRouteId, 'Tools', 4900, '2026-03-02')
    await spend(personalRouteId, 'Meals', 700, '2025-12-31')
    const deleted = await spend(personalRouteId, 'Meals', 9999, '2026-03-03')
    await softDeleteExpense(db, deleted.id)

    // #when
    const rows = await getYearDailyTotals(db, personalRouteId, businessRouteId, '2026')

    // #then
    expect(rows).toEqual([{ date: '2026-03-02', currency: 'USD', total: 5400, count: 2 }])
  })
})

it('finds the largest expense in each currency within the year cutoff and selected route', async () => {
  await spend(personalRouteId, 'Meals', 400, '2026-03-01')
  const largestUsd = await spend(personalRouteId, 'Meals', 800, '2026-03-02')
  const largestCad = await spend(personalRouteId, 'Meals', 1000, '2026-03-02', 'CAD')
  await spend(personalRouteId, 'Meals', 1400, '2026-03-03')
  await spend(businessRouteId, 'Tools', 2200, '2026-03-02')
  const rows = await getYearExpensePeaks(db, personalRouteId, personalRouteId, '2026', '2026-03-02')
  expect(rows.map(({ id }) => id).sort()).toEqual([largestUsd.id, largestCad.id].sort())
})

describe('getYearCategoryTotals', () => {
  it('totals each category for the year with its route', async () => {
    // #given
    await spend(personalRouteId, 'Meals', 500, '2026-03-02')
    await spend(personalRouteId, 'Meals', 700, '2026-07-01')
    await spend(businessRouteId, 'Tools', 4900, '2026-03-02')

    // #when
    const rows = await getYearCategoryTotals(db, personalRouteId, businessRouteId, '2026')

    // #then
    expect(
      rows.map((r) => [r.name, r.route_type, r.total]).sort((a, b) => Number(b[2]) - Number(a[2])),
    ).toEqual([
      ['Tools', 'business', 4900],
      ['Meals', 'personal', 1200],
    ])
  })
})

describe('getYearExpenses', () => {
  it('gives the expenses of the year up to a date, with their category and route', async () => {
    // #given
    await spend(personalRouteId, 'Meals', 400, '2025-12-31')
    const meal = await spend(personalRouteId, 'Meals', 500, '2026-01-01')
    const tool = await spend(businessRouteId, 'Tools', 4900, '2026-03-02')
    await spend(personalRouteId, 'Meals', 600, '2026-03-03')

    // #when
    const rows = await getYearExpenses(db, personalRouteId, businessRouteId, '2026', '2026-03-02')

    // #then
    expect(
      rows.map(({ id, category_name, route_type }) => [id, category_name, route_type]),
    ).toEqual([
      [meal.id, 'Meals', 'personal'],
      [tool.id, 'Tools', 'business'],
    ])
  })

  it('leaves out removed and hidden charges and other routes', async () => {
    // #given
    const removed = await spend(personalRouteId, 'Meals', 400, '2026-01-01')
    await softDeleteExpense(db, removed.id)
    const hidden = await spend(personalRouteId, 'Meals', 500, '2026-01-02')
    await db.execute('UPDATE expenses SET deleted_at = ? WHERE id = ?', [OUT_OF_SERIES, hidden.id])
    await spend(businessRouteId, 'Tools', 4900, '2026-03-02')

    // #then
    const rows = await getYearExpenses(db, personalRouteId, personalRouteId, '2026', '2026-12-31')
    expect(rows).toEqual([])
  })
})

describe('getExpenseYears', () => {
  it('lists the years with expenses of these routes, newest first', async () => {
    // #given
    await spend(personalRouteId, 'Meals', 400, '2023-05-01')
    await spend(personalRouteId, 'Meals', 400, '2026-01-01')
    await spend(personalRouteId, 'Meals', 400, '2026-02-01')
    await spend(businessRouteId, 'Tools', 400, '2025-01-01')
    await softDeleteExpense(db, (await spend(personalRouteId, 'Meals', 400, '2024-01-01')).id)

    // #then
    expect(await getExpenseYears(db, personalRouteId, personalRouteId)).toEqual(['2026', '2023'])
    expect(await getExpenseYears(db, personalRouteId, businessRouteId)).toEqual([
      '2026',
      '2025',
      '2023',
    ])
  })
})

it('gives the month in which each route was first logged', async () => {
  // #given
  await spend(personalRouteId, 'Meals', 400, '2025-03-09')
  await spend(personalRouteId, 'Meals', 400, '2026-01-01')
  await softDeleteExpense(db, (await spend(personalRouteId, 'Meals', 400, '2024-01-01')).id)

  // #then
  expect(await getFirstMonths(db, personalRouteId, businessRouteId)).toEqual({
    personal: '2025-03',
  })
})
