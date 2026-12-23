import { cleanup, fireEvent, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from '../App'
import { createExpense, getCategoriesByRoute, getPanelsByRoute } from '@pancakemaker/ledger/queries'
import { currentMonth, formatMonth } from '@pancakemaker/ledger/month'
import { renderWithProviders, setupTestDb } from '../test-utils'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('browsing dates across expense views', () => {
  beforeEach(async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false }))
    const { db, state } = await setupTestDb()
    const [personal] = await getPanelsByRoute(db, state.personalRouteId)
    const [business] = await getPanelsByRoute(db, state.businessRouteId)
    const [personalCategory] = await getCategoriesByRoute(db, state.personalRouteId)
    const [businessCategory] = await getCategoriesByRoute(db, state.businessRouteId)
    await createExpense(db, {
      panelId: personal.id,
      categoryId: personalCategory.id,
      date: '2025-07-09',
      amount: 1000,
      currency: 'USD',
    })
    await createExpense(db, {
      panelId: personal.id,
      categoryId: personalCategory.id,
      date: '2025-08-14',
      amount: 2000,
      currency: 'USD',
    })
    await createExpense(db, {
      panelId: business.id,
      categoryId: businessCategory.id,
      date: '2025-08-14',
      amount: 3000,
      currency: 'USD',
    })
  })

  it('keeps a chosen month across tabs and expense details, with a way back to this month', async () => {
    const app = renderWithProviders(<App />, '/personal?month=2025-09')
    await screen.findByText('September 2025')
    fireEvent.click(screen.getByRole('button', { name: 'Previous month' }))
    await screen.findByText('August 2025')

    fireEvent.click(screen.getAllByRole('link', { name: 'Business', exact: true })[0])
    fireEvent.click(await screen.findByRole('button', { name: /Hosting/ }))
    expect(await screen.findByText('August 2025')).toBeTruthy()

    fireEvent.click(screen.getAllByRole('link', { name: 'Dashboard', exact: true })[0])
    expect(await screen.findByRole('link', { name: /Review August/ })).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'Yearly review' })).toBeTruthy()

    app.unmount()
    renderWithProviders(<App />, '/settings')
    fireEvent.click(screen.getAllByRole('link', { name: 'Dashboard', exact: true })[0])
    expect(await screen.findByRole('link', { name: /Review August/ })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'This month' }))
    expect(await screen.findByText(formatMonth(currentMonth()))).toBeTruthy()
  })

  it('opens the selected month with the same filter from the year chart', async () => {
    renderWithProviders(<App />, '/year/2025?month=2025-07')
    expect(screen.getByRole('heading', { name: 'Yearly review' })).toBeTruthy()
    let scope = screen.getByRole('group', { name: 'Spending scope' })
    fireEvent.click(within(scope).getByRole('button', { name: /personal/i }))
    fireEvent.click(await screen.findByRole('button', { name: 'August, $20.00' }))
    fireEvent.click(screen.getByRole('button', { name: /August 14, \$20.00 logged/ }))
    expect(screen.getByText(/logged · 1 expense/)).toBeTruthy()

    fireEvent.click(screen.getByRole('link', { name: /Review August/ }))
    expect(await screen.findByRole('heading', { name: 'Monthly review' })).toBeTruthy()
    scope = screen.getByRole('group', { name: 'Spending scope' })
    expect(within(scope).getByRole('button', { name: /personal/i })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    expect(await screen.findByText('vs Jul 2025')).toBeTruthy()
    expect(screen.getAllByText('+$10.00').length).toBeGreaterThan(0)
  })
})
