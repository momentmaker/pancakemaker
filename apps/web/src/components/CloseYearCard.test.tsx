import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { tagExpense } from '@pancakemaker/ledger/lenses'
import { createExpense, getCategoriesByRoute, getPanelsByRoute } from '@pancakemaker/ledger/queries'
import { getTaxExpenses } from '@pancakemaker/ledger/tax-expenses'
import { ReceiptsContext, type ReceiptsContextValue } from '../hooks/useReceipts.js'
import { rememberPack } from '../lib/year-notes.js'
import { getTestDb, renderWithProviders, setupTestDb } from '../test-utils.js'
import { CloseYearCard } from './CloseYearCard.js'

const STORES_RECEIPTS = { signedIn: true, waiting: [] } as unknown as ReceiptsContextValue

async function spend(date: string): Promise<string> {
  const { db, state } = getTestDb()
  const [panel] = await getPanelsByRoute(db, state.businessRouteId)
  const [category] = await getCategoriesByRoute(db, state.businessRouteId)
  const place = { panelId: panel.id, categoryId: category.id }
  const values = { amount: 1000, currency: 'USD', date, description: 'Example Hotel' }
  return (await createExpense(db, { ...place, ...values })).id
}

const show = () =>
  renderWithProviders(
    <ReceiptsContext.Provider value={STORES_RECEIPTS}>
      <CloseYearCard today="2027-01-10" />
    </ReceiptsContext.Provider>,
  )

const settle = async (id: string): Promise<void> => {
  const { db, state } = getTestDb()
  await tagExpense(db, state.userId, id, ['no-receipt'])
}

describe('CloseYearCard', () => {
  beforeEach(async () => {
    await setupTestDb()
  })

  afterEach(() => {
    cleanup()
    localStorage.clear()
    vi.restoreAllMocks()
  })

  it('leads to the year with the number of steps left', async () => {
    await spend('2026-03-05')
    show()
    const link = await screen.findByRole('link', { name: 'Close 2026: 1 step left' })
    expect(link.getAttribute('href')).toBe('/year/2026/close')
  })

  it('asks for the Tax Pack when nothing else is left', async () => {
    await settle(await spend('2026-03-05'))
    show()
    expect(await screen.findByRole('link', { name: 'Close 2026: make the Tax Pack' })).toBeTruthy()
  })

  it('goes away once the pack is made too', async () => {
    // #given
    const { db, state } = getTestDb()
    await settle(await spend('2026-03-05'))
    const expenses = await getTaxExpenses(db, state.userId)
    rememberPack(state.userId, { from: '2026-01-01', to: '2026-12-31' }, expenses)
    const read = vi.spyOn(db, 'query')

    // #when
    show()

    // #then
    await waitFor(() => expect(read).toHaveBeenCalled())
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(screen.queryByRole('link')).toBeNull()
  })

  it('comes back when something changed since the pack', async () => {
    const { state } = getTestDb()
    await settle(await spend('2026-03-05'))
    rememberPack(state.userId, { from: '2026-01-01', to: '2026-12-31' }, [])
    show()
    expect(
      await screen.findByRole('link', { name: 'Close 2026: the Tax Pack is out of date' }),
    ).toBeTruthy()
  })

  it('stays away from a year without such expenses', async () => {
    await spend('2025-03-05')
    show()
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(screen.queryByRole('link')).toBeNull()
  })

  it('can be hidden for that year', async () => {
    // #given
    await spend('2026-03-05')
    const { unmount } = show()

    // #when
    fireEvent.click(await screen.findByRole('button', { name: 'Hide closing 2026' }))

    // #then
    expect(screen.queryByRole('link')).toBeNull()
    unmount()
    show()
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(screen.queryByRole('link')).toBeNull()
  })
})
