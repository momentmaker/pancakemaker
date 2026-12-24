import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  getEditableExpense,
  getMonthlySeries,
  removeRecurringSeries,
} from '@pancakemaker/ledger/expense-actions'
import {
  createExpense,
  getCategoriesByRoute,
  getPanelsByRoute,
  type ExpenseRow,
} from '@pancakemaker/ledger/queries'
import { generateRecurringExpenses } from '@pancakemaker/ledger/recurring-generator'
import { App } from '../App'
import { getTestDb, renderWithProviders, setupTestDb } from '../test-utils'

beforeEach(async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false }))
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-24T12:00:00') })
  await setupTestDb()
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

type Panels = 'monthly' | 'annual' | null

/** Adds an expense and, in a recurring panel, its charges up to today. */
async function add(date: string, recurrence: Panels = 'monthly'): Promise<void> {
  const { db, state } = getTestDb()
  const panels = await getPanelsByRoute(db, state.personalRouteId)
  const panel = panels.find((candidate) => candidate.recurrence_type === recurrence)!
  const [category] = await getCategoriesByRoute(db, state.personalRouteId)
  await createExpense(db, {
    panelId: panel.id,
    categoryId: category.id,
    amount: 1500,
    currency: 'USD',
    date,
    description: 'Example Hosting',
  })
  await generateRecurringExpenses(db)
}

async function chargeOn(date: string) {
  const { db, state } = getTestDb()
  const [row] = await db.query<ExpenseRow>('SELECT * FROM expenses WHERE date = ?', [date])
  return (await getEditableExpense(db, state.userId, row.id))!
}

async function dayOfSeries(): Promise<number | undefined> {
  const { db, state } = getTestDb()
  const [first] = await db.query<ExpenseRow>(
    'SELECT * FROM expenses WHERE source_expense_id IS NULL',
  )
  const charge = (await getEditableExpense(db, state.userId, first.id))!
  return (await getMonthlySeries(db, state.userId, charge))?.day
}

async function open(date: string): Promise<HTMLElement> {
  const { panel_id } = await chargeOn(date)
  renderWithProviders(<App />, `/personal/panel/${panel_id}?month=${date.slice(0, 7)}`)
  fireEvent.click(await screen.findByTitle('Open expense details'))
  return (await screen.findByLabelText('Amount (USD)')).closest('dialog')!
}

const daySelect = (dialog: HTMLElement): HTMLSelectElement =>
  within(dialog).getByLabelText<HTMLSelectElement>('Repeats on day')

const choose = (dialog: HTMLElement, day: string): void => {
  fireEvent.change(daySelect(dialog), { target: { value: day } })
}

describe('the day a monthly charge repeats on', () => {
  it('starts with the day of the series and says when the next charge is', async () => {
    await add('2026-10-03')
    const dialog = await open('2026-12-03')
    expect(daySelect(dialog).value).toBe('3')
    expect(dialog.textContent).toContain('Next charge: Jan 3, 2027.')
  })

  it('shows the next charge for the chosen day before saving', async () => {
    await add('2026-10-03')
    const dialog = await open('2026-12-03')
    choose(dialog, '23')
    expect(dialog.textContent).toContain('Next charge: Jan 23, 2027.')
    expect(await dayOfSeries()).toBe(3)
  })

  it('is saved and can be undone', async () => {
    // #given
    await add('2026-10-03')
    const dialog = await open('2026-12-03')

    // #when
    choose(dialog, '23')
    fireEvent.click(within(dialog).getByText('Save changes'))

    // #then
    const undo = await screen.findByRole('button', { name: 'Undo' })
    expect(screen.getByText('Changed Example Hosting to repeat on day 23')).toBeTruthy()
    expect(await dayOfSeries()).toBe(23)

    // #when
    fireEvent.click(undo)

    // #then
    await waitFor(async () => expect(await dayOfSeries()).toBe(3))
  })

  it('leaves the open charge as it was', async () => {
    // #given
    await add('2026-10-03')
    const before = await chargeOn('2026-12-03')
    const dialog = await open('2026-12-03')

    // #when
    choose(dialog, '23')
    fireEvent.click(within(dialog).getByText('Save changes'))
    await screen.findByRole('button', { name: 'Undo' })

    // #then
    expect(await chargeOn('2026-12-03')).toEqual(before)
  })

  it('is saved together with a new amount', async () => {
    // #given
    await add('2026-10-03')
    const dialog = await open('2026-12-03')

    // #when
    fireEvent.change(within(dialog).getByLabelText('Amount (USD)'), { target: { value: '20' } })
    choose(dialog, '23')
    fireEvent.click(within(dialog).getByText('Save changes'))
    await screen.findByRole('button', { name: 'Undo' })

    // #then
    expect((await chargeOn('2026-12-03')).amount).toBe(2000)
    expect(await dayOfSeries()).toBe(23)
  })

  it('offers days 1 to 28, which every month has', async () => {
    await add('2026-12-03')
    const options = [...daySelect(await open('2026-12-03')).options].map(({ value }) => value)
    expect(options).toEqual(Array.from({ length: 28 }, (_, index) => String(index + 1)))
  })

  it('keeps day 31 as a choice for a series that is on it', async () => {
    // #given
    await add('2026-10-31')
    const dialog = await open('2026-11-30')

    // #then
    expect(daySelect(dialog).value).toBe('31')
    expect(dialog.textContent).toContain('Next charge: Dec 31, 2026.')
    expect(within(dialog).getByText<HTMLButtonElement>('Save changes').disabled).toBe(true)
  })

  it.each<[string, Panels]>([
    ['an annual charge', 'annual'],
    ['a one-time expense', null],
  ])('isn’t offered for %s', async (_name, recurrence) => {
    await add('2026-12-03', recurrence)
    const dialog = await open('2026-12-03')
    expect(within(dialog).queryByLabelText('Repeats on day')).toBeNull()
  })

  it('isn’t offered once the series was stopped', async () => {
    // #given
    await add('2026-11-03')
    const { db, state } = getTestDb()
    await removeRecurringSeries(db, state.userId, await chargeOn('2026-12-03'))

    // #then
    const dialog = await open('2026-11-03')
    expect(within(dialog).queryByLabelText('Repeats on day')).toBeNull()
  })
})
