import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { renderWithProviders, setupTestDb } from '../test-utils'
import ExpenseImport from './ExpenseImport'

afterEach(cleanup)

describe('ExpenseImport', () => {
  beforeEach(async () => {
    await setupTestDb()
  })

  it('keeps deselected rows and standalone review notes after saving batches', async () => {
    renderWithProviders(<ExpenseImport />, '/import')
    const first = {
      date: '2026-03-10',
      amount: '15.00',
      currency: 'USD',
      type: 'purchase',
      description: 'Airport bus',
      source: 'page 1, row 1',
    }
    fireEvent.change(screen.getByLabelText('AI response (JSON)'), {
      target: {
        value: JSON.stringify({
          transactions: [
            first,
            { ...first, amount: '9.00', description: 'Train', source: 'page 1, row 2' },
          ],
          review: [{ source: 'page 2', note: 'One charge is unreadable.' }],
        }),
      },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Preview import' }))
    const panel = (await screen.findByRole('option', {
      name: 'Personal · Daily (USD)',
    })) as HTMLOptionElement
    fireEvent.change(screen.getByLabelText('Destination panel'), { target: { value: panel.value } })
    const category = screen.getByRole<HTMLOptionElement>('option', { name: 'Transport' })
    fireEvent.change(screen.getByLabelText('Category for selected expenses'), {
      target: { value: category.value },
    })
    await screen.findByRole('button', { name: 'Import 2 selected' })

    fireEvent.click(screen.getByRole('checkbox', { name: /Train/ }))
    fireEvent.click(screen.getByLabelText('I reviewed the selected rows and they are expenses.'))
    fireEvent.click(screen.getByRole('button', { name: 'Import 1 selected' }))

    expect(await screen.findByText(/0 selected of 1 draft transactions/)).toBeTruthy()
    const train = screen.getByRole('checkbox', { name: /Train/ }) as HTMLInputElement
    expect(train.checked).toBe(false)

    await waitFor(() => expect(train.disabled).toBe(false))
    fireEvent.click(train)
    fireEvent.click(screen.getByLabelText('I reviewed the selected rows and they are expenses.'))
    fireEvent.click(screen.getByRole('button', { name: 'Import 1 selected' }))

    expect(await screen.findByText(/0 selected of 0 draft transactions/)).toBeTruthy()
    expect(screen.getByRole('listitem', { hidden: true }).textContent).toContain(
      'One charge is unreadable.',
    )
  })
})
