import { cleanup, fireEvent, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from '../App'
import {
  createExpense,
  createPanel,
  getCategoriesByRoute,
  upsertExchangeRates,
} from '@pancakemaker/ledger/queries'
import { getTestDb, renderWithProviders, setupTestDb } from '../test-utils'

beforeEach(async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false }))
  await setupTestDb()
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

async function showCategory(expenses: [amount: number, currency: string][]) {
  const { db, state } = getTestDb()
  const [category] = await getCategoriesByRoute(db, state.personalRouteId)
  const trip = await createPanel(db, state.personalRouteId, 'Trip', 'JPY', 5)
  for (const [amount, currency] of expenses) {
    await createExpense(db, {
      panelId: trip.id,
      categoryId: category.id,
      amount,
      currency,
      date: '2026-12-02',
    })
  }
  renderWithProviders(<App />, `/personal/category/${category.id}?month=2026-12`)
}

describe('a category with foreign expenses', () => {
  it('shows the trend in the base currency', async () => {
    // #given
    await upsertExchangeRates(getTestDb().db, 'USD', '2026-12-02', { JPY: 150 })
    await showCategory([[1500000, 'JPY']])
    await screen.findByText('$100.00')

    // #when
    const december = screen.getByText('Dec').parentElement!
    fireEvent.mouseEnter(december)

    // #then
    expect(december.textContent).toContain('$100.00')
  })

  it('adds up each panel in its own currency', async () => {
    await upsertExchangeRates(getTestDb().db, 'USD', '2026-12-02', { JPY: 150 })
    await showCategory([
      [1000, 'USD'],
      [50000, 'JPY'],
    ])
    expect(await screen.findByText('¥2,000')).toBeTruthy()
  })
})
