import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createExpense,
  createPanel,
  getCategoriesByRoute,
  upsertExchangeRates,
} from '@pancakemaker/ledger/queries'
import { getTestDb, renderWithProviders, setupTestDb } from '../test-utils'
import { RouteView } from './RouteView'

beforeEach(async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false }))
  await setupTestDb()
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

async function addExpense(description: string) {
  const category = await screen.findByLabelText('Category')
  fireEvent.click(category)
  fireEvent.click(within(category.parentElement!).getAllByText('Health').at(-1)!)
  fireEvent.change(screen.getByLabelText('Amount'), { target: { value: '30' } })
  fireEvent.click(screen.getByText('+ More details'))
  fireEvent.change(screen.getByLabelText('Description'), { target: { value: description } })
  fireEvent.submit(screen.getByLabelText('Amount').closest('form')!)
}

describe('adding an expense on a route page', () => {
  it('turns +tags in the note into tags', async () => {
    // #given
    const { db } = getTestDb()
    renderWithProviders(<RouteView type="personal" />, '/personal')
    await screen.findAllByText('Health')

    // #when
    await addExpense('printer paper +deductible')

    // #then
    await waitFor(async () => {
      expect(await db.query('SELECT description FROM expenses')).toEqual([
        { description: 'printer paper' },
      ])
    })
    expect(await db.query('SELECT name FROM tags')).toEqual([{ name: 'deductible' }])
  })

  it('updates the totals on the Panels tab', async () => {
    // #given
    renderWithProviders(<RouteView type="personal" />, '/personal')
    await screen.findAllByText('Health')

    // #when
    await addExpense('printer paper')
    fireEvent.click(screen.getByText('Panels'))

    // #then
    expect(await screen.findByText('$30.00')).toBeTruthy()
    expect(screen.getByText('1 expense')).toBeTruthy()
  })
})

describe('a panel card with several currencies', () => {
  async function showPanels() {
    const { db, state } = getTestDb()
    const [category] = await getCategoriesByRoute(db, state.personalRouteId)
    const trip = await createPanel(db, state.personalRouteId, 'Trip', 'JPY', 5)
    for (const [amount, currency] of [
      [1000, 'USD'],
      [50000, 'JPY'],
    ] as const) {
      await createExpense(db, {
        panelId: trip.id,
        categoryId: category.id,
        amount,
        currency,
        date: '2026-01-15',
      })
    }
    renderWithProviders(<RouteView type="personal" />, '/personal')
    fireEvent.click(await screen.findByText('Panels'))
  }

  it('adds them up in the panel’s currency', async () => {
    await upsertExchangeRates(getTestDb().db, 'USD', '2026-01-15', { JPY: 150 })
    await showPanels()
    expect(await screen.findByText('¥2,000')).toBeTruthy()
  })

  it('says what is left out while there is no exchange rate', async () => {
    await showPanels()
    expect(await screen.findByText(/Excludes 1 amount in USD/)).toBeTruthy()
  })
})
