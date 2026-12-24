import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createExpense, getCategoriesByRoute, getPanelsByRoute } from '@pancakemaker/ledger/queries'
import { getTestDb, renderWithProviders, setupTestDb } from '../test-utils.js'
import { PancakesCard } from './PancakesCard.js'

async function spend(date: string, times: number): Promise<void> {
  const { db, state } = getTestDb()
  const [panel] = await getPanelsByRoute(db, state.personalRouteId)
  const [category] = await getCategoriesByRoute(db, state.personalRouteId)
  const place = { panelId: panel.id, categoryId: category.id }
  for (let each = 0; each < times; each++) {
    await createExpense(db, { ...place, amount: 1000, currency: 'USD', date })
  }
}

const show = (today = '2027-01-10') => renderWithProviders(<PancakesCard today={today} />)

/** Waits until the card has looked at the year. */
async function showNothing(today?: string): Promise<void> {
  const read = vi.spyOn(getTestDb().db, 'query')
  show(today)
  await waitFor(() => expect(read).toHaveBeenCalled())
  await Promise.all(read.mock.results.map(({ value }) => value as Promise<unknown>))
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(screen.queryByRole('link')).not.toBeInTheDocument()
}

describe('PancakesCard', () => {
  beforeEach(async () => {
    await setupTestDb()
  })

  afterEach(() => {
    cleanup()
    localStorage.clear()
    vi.restoreAllMocks()
  })

  it('leads to the year that just ended', async () => {
    await spend('2026-03-05', 10)
    show()
    const link = await screen.findByRole('link', { name: 'Your 2026 in pancakes is ready' })
    expect(link).toHaveAttribute('href', '/year/2026/pancakes')
  })

  it('stays away from a year with too few expenses', async () => {
    await spend('2026-03-05', 9)
    await showNothing()
  })

  it('doesn’t count what is still to come', async () => {
    await spend('2026-03-05', 9)
    await spend('2026-12-28', 1)
    await showNothing('2026-12-20')
  })

  it('can be hidden for that year', async () => {
    // #given
    await spend('2026-03-05', 10)
    const { unmount } = show()

    // #when
    fireEvent.click(await screen.findByRole('button', { name: 'Hide 2026 in pancakes' }))

    // #then
    expect(screen.queryByRole('link')).not.toBeInTheDocument()
    unmount()
    await showNothing()
  })

  it.each([
    ['outside of its weeks', '2027-02-01', '/'],
    ['in the demo', '2027-01-10', '/demo/chaos-goblin'],
  ])('doesn’t even look at the year %s', async (_when, today, route) => {
    // #given
    await spend('2026-03-05', 10)
    const read = vi.spyOn(getTestDb().db, 'query')

    // #when
    const card = <PancakesCard today={today} />
    renderWithProviders(
      <Routes>
        <Route path="/" element={card} />
        <Route path="/demo/:persona" element={card} />
      </Routes>,
      route,
    )
    await new Promise((resolve) => setTimeout(resolve, 20))

    // #then
    expect(read.mock.calls.filter(([sql]) => sql.includes('FROM expenses'))).toEqual([])
  })
})
