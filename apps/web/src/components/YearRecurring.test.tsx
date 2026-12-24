import { cleanup, render, screen, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it } from 'vitest'
import type { YearCharges, YearPriceChange } from '../db/renewals.js'
import { NextYear, PriceChanges } from './YearRecurring.js'

afterEach(cleanup)

const convert = (amount: number, currency: string): number =>
  currency === 'JPY' ? Math.round(amount / 1.5) : currency === 'XYZ' ? 0 : amount
const canConvert = (currency: string): boolean => currency !== 'XYZ'
const RATES = { currency: 'USD', convert, canConvert }

const hosting = {
  seriesId: 'hosting',
  name: 'Example Hosting',
  panelId: 'panel-1',
  routeType: 'business',
  recurrenceType: 'monthly',
  currency: 'USD',
} as const

const domain = {
  ...hosting,
  seriesId: 'domain',
  name: 'Example Domain',
  recurrenceType: 'annual',
} as const

const price = (changes: Partial<YearPriceChange> = {}): YearPriceChange => ({
  ...hosting,
  from: 1000,
  to: 1500,
  since: '2026-03-05',
  perYear: 6000,
  ...changes,
})

const charges = (changes: Partial<YearCharges> = {}): YearCharges => ({
  ...hosting,
  charges: 12,
  total: 18000,
  ...changes,
})

const show = (ui: ReactNode): void => {
  render(<MemoryRouter>{ui}</MemoryRouter>)
}

const textOf = (element: HTMLElement): string => element.textContent!.replace(/\s+/g, ' ').trim()

const items = (): string[] => screen.getAllByRole('listitem').map(textOf)

describe('PriceChanges', () => {
  it('shows both prices, since when, and what it adds per year', () => {
    show(<PriceChanges changes={[price()]} {...RATES} />)
    expect(items()).toEqual([
      'Example Hosting$10.00 → $15.00 a month since Mar 5, 2026+$60.00 a year',
    ])
  })

  it('shows a lower annual price in its own currency', () => {
    const change = { ...domain, currency: 'JPY', from: 3000, to: 2000, perYear: -1000 }
    show(<PriceChanges changes={[price(change)]} {...RATES} />)
    expect(items()[0]).toContain('¥30 → ¥20 a year since Mar 5, 2026')
    expect(items()[0]).toContain('−¥10 a year')
  })

  it('puts what adds or saves the most first, whatever its currency', () => {
    const changes = [
      price({ ...domain, perYear: 5000 }),
      price({ seriesId: 'yen', name: 'Yen', currency: 'JPY', perYear: 7000 }),
      price({ perYear: -6000 }),
    ]
    show(<PriceChanges changes={changes} {...RATES} />)
    expect(items().map((text) => text.slice(0, 7))).toEqual(['Example', 'Example', 'Yen¥10 '])
    expect(items()[0]).toContain('Example Hosting')
  })

  it('shows nothing without a change', () => {
    show(<PriceChanges changes={[]} {...RATES} />)
    expect(screen.queryByRole('heading')).toBeNull()
  })
})

describe('NextYear', () => {
  it('adds up what is coming, split into monthly and annual', () => {
    show(
      <NextYear
        year="2027"
        charges={[charges(), charges({ ...domain, charges: 1, total: 2500 })]}
        {...RATES}
      />,
    )
    expect(screen.getByRole('heading', { name: '2027 starts at $205.00' })).toBeTruthy()
    expect(screen.getByText('Monthly $180.00 · Annual $25.00')).toBeTruthy()
  })

  it('lists the charges by cost, each with a link to its panel', () => {
    show(
      <NextYear
        year="2027"
        charges={[charges({ ...domain, charges: 1, total: 2500 }), charges()]}
        {...RATES}
      />,
    )
    expect(items()).toEqual(['Example Hosting12 × $15.00$180.00', 'Example Domainonce$25.00'])
    const link = within(screen.getAllByRole('listitem')[0]).getByRole('link')
    expect(link.getAttribute('href')).toBe('/business/panel/panel-1')
  })

  it('names what it can’t convert instead of counting it', () => {
    show(
      <NextYear
        year="2027"
        charges={[charges(), charges({ ...domain, currency: 'XYZ' })]}
        {...RATES}
      />,
    )
    expect(screen.getByRole('heading', { name: '2027 starts at $180.00' })).toBeTruthy()
    expect(screen.getByText(/Excludes 1 amount in XYZ/)).toBeTruthy()
  })

  it('says how to get there without recurring charges', () => {
    show(<NextYear year="2027" charges={[]} {...RATES} />)
    expect(screen.getByText(/Add an expense to a monthly or annual panel/)).toBeTruthy()
  })
})
