import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { CategoryChange, NameChange } from '../lib/year-comparison.js'
import { YearChanges } from './YearChanges.js'

afterEach(cleanup)

const NO_PARTS = { onlyLater: 0, onlyEarlier: 0, often: 0, perTime: 0 }

const hosting: NameChange = {
  name: 'Example Hosting',
  earlier: { count: 12, total: 12000 },
  later: { count: 12, total: 30000 },
  difference: 18000,
}

const change = (changes: Partial<CategoryChange> = {}): CategoryChange => ({
  id: 'hosting',
  name: 'Hosting',
  color: '#60a5fa',
  route: 'business',
  earlier: 12000,
  later: 53200,
  difference: 41200,
  parts: { ...NO_PARTS, onlyLater: 23200, perTime: 18000 },
  names: [
    {
      name: 'Example Domains',
      earlier: { count: 0, total: 0 },
      later: { count: 2, total: 23200 },
      difference: 23200,
    },
    hosting,
  ],
  ...changes,
})

const show = (changes: CategoryChange[]): void => {
  render(
    <YearChanges changes={changes} years={{ earlier: '2025', later: '2026' }} currency="USD" />,
  )
}

const textOf = (element: HTMLElement): string => element.textContent!.replace(/\s+/g, ' ').trim()

const rows = (): HTMLElement[] => screen.getAllByRole('group')

describe('YearChanges', () => {
  it('shows each category with both totals and the difference', () => {
    show([change()])
    const summary = textOf(rows()[0].querySelector('summary')!)
    expect(summary).toContain('Hosting')
    expect(summary).toContain('Business')
    expect(summary).toContain('$120.00 → $532.00')
    expect(summary).toContain('+$412.00')
  })

  it('sums up why, without the parts that are zero', () => {
    show([change()])
    expect(textOf(screen.getByRole('list', { name: 'Why Hosting changed' }))).toBe(
      '+$232.00 not in 2025+$180.00 more per time',
    )
  })

  it.each([
    ['onlyEarlier', -500, '−$5.00 not in 2026'],
    ['often', 500, '+$5.00 more often'],
    ['often', -500, '−$5.00 less often'],
    ['perTime', -500, '−$5.00 less per time'],
  ] as const)('names the part %s of %i', (part, amount, text) => {
    show([change({ parts: { ...NO_PARTS, [part]: amount } })])
    expect(textOf(screen.getByRole('list', { name: 'Why Hosting changed' }))).toBe(text)
  })

  it('names no direction for a category with refunds', () => {
    const refund = {
      name: 'Cashback',
      earlier: { count: 1, total: -1000 },
      later: { count: 3, total: -3000 },
      difference: -2000,
    }
    show([change({ parts: { ...NO_PARTS, often: -2000, perTime: 100 }, names: [refund] })])
    expect(textOf(screen.getByRole('list', { name: 'Why Hosting changed' }))).toBe(
      '−$20.00 from how often+$1.00 from the amount per time',
    )
  })

  it.each<[string, Partial<NameChange>, string]>([
    ['times and average of both years', {}, '12 × $10.00 → 12 × $25.00'],
    [
      'only the later year for one that is new there',
      { earlier: { count: 0, total: 0 } },
      'Not in 2025 → 12 × $25.00',
    ],
    [
      'only the earlier year for one that is gone',
      { later: { count: 0, total: 0 } },
      '12 × $10.00 → not in 2026',
    ],
    [
      'an average that isn’t exact as one',
      { later: { count: 3, total: 1000 } },
      '12 × $10.00 → 3 × about $3.33',
    ],
  ])('shows %s', (_what, changes, text) => {
    show([change({ names: [{ ...hosting, ...changes }] })])
    const list = screen.getByRole('list', { name: 'Hosting by name' })
    expect(textOf(within(list).getByRole('listitem'))).toContain(text)
  })

  it('gives expenses without a description a label', () => {
    show([change({ names: [{ ...hosting, name: '' }] })])
    expect(screen.getByText('No description')).toBeTruthy()
  })

  it('shows eight categories first, and the rest with focus on the next one', () => {
    // #given
    show(Array.from({ length: 11 }, (_, i) => change({ id: `c${i}`, name: `Category ${i}` })))
    expect(rows()).toHaveLength(8)

    // #when
    fireEvent.click(screen.getByRole('button', { name: 'Show all 11' }))

    // #then
    expect(rows()).toHaveLength(11)
    expect(document.activeElement).toBe(rows()[8].closest('li'))
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('shows ten names of a category first', () => {
    // #given
    const names = Array.from({ length: 12 }, (_, i) => ({ ...hosting, name: `Name ${i}` }))
    show([change({ names })])
    const list = screen.getByRole('list', { name: 'Hosting by name' })
    expect(within(list).getAllByRole('listitem')).toHaveLength(10)

    // #when
    fireEvent.click(screen.getByRole('button', { name: 'Show all 12' }))

    // #then
    expect(within(list).getAllByRole('listitem')).toHaveLength(12)
  })

  it('says so when nothing changed', () => {
    show([])
    expect(screen.getByText('Every category is the same as in 2025.')).toBeTruthy()
  })
})
