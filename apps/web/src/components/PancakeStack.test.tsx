import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it } from 'vitest'
import type { DashboardExpenseRow } from '@pancakemaker/ledger/queries'
import type { CategorySpend } from '../hooks/useDashboardStats'
import PancakeStack from './PancakeStack'

afterEach(cleanup)

const categories: CategorySpend[] = (
  [
    ['housing', 'Housing', 85000, 'personal'],
    ['meals', 'Meals', 23200, 'personal'],
    ['travel', 'Travel', 19000, 'business'],
    ['groceries', 'Groceries', 18700, 'personal'],
    ['tools', 'Tools', 14000, 'business'],
    ['bills', 'Bills', 8500, 'personal'],
    ['gifts', 'Gifts', 2700, 'personal'],
  ] as const
).map(([id, name, amount, route]) => ({
  id,
  name,
  amount,
  route,
  color: '#00ffcc',
  previousAmount: 0,
}))

const peak: DashboardExpenseRow = {
  id: 'train',
  amount: 12200,
  currency: 'USD',
  date: '2026-12-10',
  description: 'Train',
  panel_id: 'daily',
  panel_name: 'Daily',
  category_id: 'travel',
  category_name: 'Travel',
  category_color: '#00ffcc',
  route_id: 'work',
  panel_recurrence_type: null,
}

function renderStack() {
  render(
    <MemoryRouter>
      <PancakeStack
        layers={categories}
        peaks={{ all: peak, personal: null, business: peak }}
        currency="USD"
        month="2026-12"
        period="Dec 1–13 vs Nov 1–13"
        personalRouteId="home"
      />
    </MemoryRouter>,
  )
}

describe('PancakeStack', () => {
  it('keeps five layers and includes smaller categories in the total', () => {
    renderStack()
    const chart = within(screen.getByRole('group', { name: 'Pancake layers' }))
    expect(chart.getAllByRole('button')).toHaveLength(5)
    expect(screen.getByText('$1,711.00')).toBeTruthy()
    fireEvent.click(chart.getByRole('button', { name: /Other categories/ }))
    expect(screen.getByRole('status')).toHaveTextContent('$252.00')
    fireEvent.click(screen.getByText('View grouped categories'))
    expect(screen.getByRole('link', { name: /Gifts/ })).toHaveAttribute(
      'href',
      '/personal/category/gifts?month=2026-12',
    )
  })

  it('filters layers and opens the selected period and exact expense', () => {
    renderStack()
    fireEvent.click(
      within(screen.getByRole('group', { name: 'Stack spending scope' })).getByRole('button', {
        name: /business/i,
      }),
    )
    expect(
      within(screen.getByRole('group', { name: 'Pancake layers' })).getAllByRole('button'),
    ).toHaveLength(2)
    fireEvent.click(screen.getByRole('button', { name: 'Select Tools · Business' }))
    expect(screen.getByRole('status')).toHaveTextContent('$140.00')
    expect(screen.getByRole('link', { name: /View expenses/ })).toHaveAttribute(
      'href',
      '/business/category/tools?month=2026-12',
    )
    expect(screen.getByRole('link', { name: /Biggest Pancake/ })).toHaveAttribute(
      'href',
      '/business/panel/daily?month=2026-12#expense-train',
    )
  })
})
