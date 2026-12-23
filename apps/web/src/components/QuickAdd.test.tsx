import { fireEvent, render, screen, cleanup, waitFor } from '@testing-library/react'
import { describe, it, expect, vi, afterEach } from 'vitest'
import { QuickAdd } from './QuickAdd.js'
import type { CategoryRow, PanelRow } from '@pancakemaker/ledger/queries'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

function cat(id: string, name: string): CategoryRow {
  return { id, name, route_id: 'r1', color: '#fff', sort_order: 0 } as unknown as CategoryRow
}

const categories = [cat('meals', 'Meals'), cat('health', 'Health')]

function renderForm(onAdd = vi.fn().mockResolvedValue(undefined)) {
  render(
    <QuickAdd
      open
      onClose={vi.fn()}
      categories={categories}
      onAdd={onAdd}
      panelId="p1"
      currency="USD"
    />,
  )
  return onAdd
}

function type(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } })
}

function submit() {
  fireEvent.submit(screen.getByLabelText('Amount').closest('form')!)
}

describe('QuickAdd', () => {
  it('starts on the category used last', () => {
    render(
      <QuickAdd
        open
        onClose={vi.fn()}
        categories={categories}
        onAdd={vi.fn()}
        panelId="p1"
        currency="USD"
        defaultCategoryId="health"
      />,
    )
    expect(screen.getByLabelText('Category').textContent).toContain('Health')
  })

  it('falls back to the first category when the remembered one is gone', () => {
    render(
      <QuickAdd
        open
        onClose={vi.fn()}
        categories={categories}
        onAdd={vi.fn()}
        panelId="p1"
        currency="USD"
        defaultCategoryId="deleted"
      />,
    )
    expect(screen.getByLabelText('Category').textContent).toContain('Meals')
  })

  it('reads thousands separators in the amount', async () => {
    const onAdd = renderForm()
    type('Amount', '1,200.50')
    submit()
    await waitFor(() => expect(onAdd.mock.calls[0]?.[0].amount).toBe(120050))
  })

  it.each(['12,50', '1.234,56', '0'])('saves nothing and says why for the amount %s', (typed) => {
    // #given
    const onAdd = renderForm()
    type('Amount', typed)

    // #when
    submit()

    // #then
    expect(screen.getByRole('alert', { hidden: true }).textContent).toContain('1,234.56')
    expect(onAdd).not.toHaveBeenCalled()
  })

  it('waits until the amount is finished before calling it wrong', () => {
    renderForm()
    type('Amount', '1,2')
    expect(screen.queryByRole('alert', { hidden: true })).toBeNull()
    fireEvent.blur(screen.getByLabelText('Amount'))
    expect(screen.queryByRole('alert', { hidden: true })).not.toBeNull()
  })

  it('does not save an expense without a date', () => {
    // #given
    const onAdd = renderForm()
    type('Amount', '5')
    type('Date', '')

    // #when
    submit()

    // #then
    expect(screen.getByText('Choose a date.')).toBeTruthy()
    expect(onAdd).not.toHaveBeenCalled()
  })

  it('keeps the form open and says so when saving fails', async () => {
    // #given
    vi.spyOn(console, 'error').mockImplementation(() => {})
    renderForm(vi.fn().mockRejectedValue(new Error('disk full')))
    type('Amount', '5')

    // #when
    submit()

    // #then
    expect((await screen.findByRole('alert', { hidden: true })).textContent).toContain(
      'Couldn’t save',
    )
    expect((screen.getByLabelText('Amount') as HTMLInputElement).value).toBe('5')
  })

  it('stays open until the save finishes', async () => {
    // #given
    const onClose = vi.fn()
    let finish = () => {}
    const onAdd = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)))
    render(
      <QuickAdd
        open
        onClose={onClose}
        categories={categories}
        onAdd={onAdd}
        panelId="p1"
        currency="USD"
      />,
    )
    type('Amount', '5')

    // #when
    submit()
    fireEvent.click(screen.getByText('Cancel'))
    fireEvent.click(screen.getByLabelText('Close'))

    // #then
    expect(onClose).not.toHaveBeenCalled()
    finish()
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
  })

  it.each([
    ['America/Los_Angeles', '2027-01-01T04:00:00Z', '2026-12-31'],
    ['Asia/Tokyo', '2026-12-31T23:00:00Z', '2027-01-01'],
  ])('starts on today’s date in %s', (timeZone, now, today) => {
    vi.stubEnv('TZ', timeZone)
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(now) })
    renderForm()
    expect((screen.getByLabelText('Date') as HTMLInputElement).value).toBe(today)
  })

  it.each([
    ['every panel repeats its expenses', [{ route_id: 'r1', recurrence_type: 'monthly' }]],
    ['there is no active panel', []],
  ])('explains when %s', (_case, panels) => {
    render(
      <QuickAdd
        open
        onClose={vi.fn()}
        categories={categories}
        onAdd={vi.fn()}
        panels={panels.map((panel) => ({ is_archived: 0, ...panel }) as PanelRow)}
      />,
    )
    expect(screen.getByText(/one-time panel/)).toBeTruthy()
  })

  it('does not ask for a panel while the panels are loading', () => {
    render(<QuickAdd open onClose={vi.fn()} categories={categories} onAdd={vi.fn()} />)
    expect(screen.queryByText(/one-time panel/)).toBeNull()
  })
})
