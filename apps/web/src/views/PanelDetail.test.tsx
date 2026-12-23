import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from '../App'
import type { Database } from '@pancakemaker/ledger/interface'
import {
  createExpense,
  createPanel,
  getCategoriesByRoute,
  getPanelsByRoute,
  upsertExchangeRates,
  type PanelRow,
} from '@pancakemaker/ledger/queries'
import { createReceipt, getReceipt } from '@pancakemaker/ledger/receipts'
import { generateRecurringExpenses } from '@pancakemaker/ledger/recurring-generator'
import { localDateString } from '@pancakemaker/ledger/month'
import { getTestDb, renderWithProviders, setupTestDb } from '../test-utils'

const ID = '11111111-1111-4111-8111-111111111111'

function watchPanelLog(db: Database): boolean[] {
  const { execute, transaction } = db
  const queuedInTransaction: boolean[] = []
  let open = false
  db.transaction = async (fn) => {
    await transaction(async (tx) => {
      open = true
      try {
        await fn(tx)
      } finally {
        open = false
      }
    })
  }
  db.execute = (sql, params) => {
    if (sql.startsWith('INSERT INTO sync_log') && params?.[2] === 'panels') {
      queuedInTransaction.push(open)
    }
    return execute(sql, params)
  }
  return queuedInTransaction
}

beforeEach(async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false }))
  await setupTestDb()
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('deleting a panel from its page', () => {
  it.each([
    ['removes receipts with the expenses', 'Delete panel and all expenses', true],
    ['keeps receipts of moved expenses', 'Delete panel only (move expenses to Daily)', false],
  ])('%s', async (_name, button, removed) => {
    // #given
    const { db, state } = getTestDb()
    const [, panel] = await getPanelsByRoute(db, state.personalRouteId)
    const [category] = await getCategoriesByRoute(db, state.personalRouteId)
    const expense = await createExpense(db, {
      panelId: panel.id,
      categoryId: category.id,
      amount: 1500,
      currency: 'USD',
      date: '2026-01-15',
    })
    await createReceipt(db, state.userId, {
      id: ID,
      expenseKey: expense.id,
      contentType: 'image/jpeg',
      byteSize: 100,
    })
    const queuedInTransaction = watchPanelLog(db)
    renderWithProviders(<App />, `/personal/panel/${panel.id}`)
    fireEvent.click(await screen.findByRole('button', { name: 'Panel actions' }))
    fireEvent.click(screen.getByRole('button', { name: 'Delete panel' }))

    // #when
    fireEvent.click(await screen.findByText(button))

    // #then
    await waitFor(async () => {
      expect(await db.query('SELECT id FROM panels WHERE id = ?', [panel.id])).toEqual([])
    })
    expect((await getReceipt(db, ID))?.deleted_at !== null).toBe(removed)
    expect(queuedInTransaction).toEqual([true])
    const [expenseAfter] = await db.query<{ panel_id: string }>('SELECT panel_id FROM expenses')
    const [logged] = await db.query<{ payload: string }>(
      "SELECT payload FROM sync_log WHERE table_name = 'panels' AND action = 'delete'",
    )
    expect(JSON.parse(logged.payload)).toMatchObject({
      id: panel.id,
      reassignToPanelId: removed ? null : expenseAfter.panel_id,
    })
  })

  async function openDialog(panelId: string, month: string) {
    renderWithProviders(<App />, `/personal/panel/${panelId}?month=${month}`)
    fireEvent.click(await screen.findByRole('button', { name: 'Panel actions' }))
    fireEvent.click(screen.getByRole('button', { name: 'Delete panel' }))
    await screen.findByText('Delete panel and all expenses')
  }

  it('counts the expenses of every month', async () => {
    // #given
    const { db, state } = getTestDb()
    const [panel] = await getPanelsByRoute(db, state.personalRouteId)
    const [category] = await getCategoriesByRoute(db, state.personalRouteId)
    for (const date of ['2025-01-10', '2025-02-10', '2025-03-10']) {
      await createExpense(db, {
        panelId: panel.id,
        categoryId: category.id,
        amount: 1000,
        currency: 'USD',
        date,
      })
    }

    // #when
    await openDialog(panel.id, '2026-01')

    // #then
    expect(await screen.findByText(/This panel has 3 expenses/)).toBeTruthy()
  })

  it('offers no move when only recurring panels are left', async () => {
    const { db, state } = getTestDb()
    const [daily] = await getPanelsByRoute(db, state.personalRouteId)
    await openDialog(daily.id, '2026-01')
    expect(screen.queryByText(/Delete panel only/)).toBeNull()
  })

  it('says why expenses can’t be kept', async () => {
    // #given
    const { db, state } = getTestDb()
    const [daily] = await getPanelsByRoute(db, state.personalRouteId)
    const [category] = await getCategoriesByRoute(db, state.personalRouteId)
    await createExpense(db, {
      panelId: daily.id,
      categoryId: category.id,
      amount: 1000,
      currency: 'USD',
      date: '2026-01-10',
    })

    // #when
    await openDialog(daily.id, '2026-01')

    // #then
    expect(await screen.findByText(/To keep them, create a one-time panel first/)).toBeTruthy()
  })

  it('moves expenses to a panel in the same currency, by name', async () => {
    const { db, state } = getTestDb()
    await createPanel(db, state.personalRouteId, 'Old Trip', 'JPY', 5)
    const trip = await createPanel(db, state.personalRouteId, 'New Trip', 'JPY', 6)
    await openDialog(trip.id, '2026-01')
    expect(await screen.findByText('Delete panel only (move expenses to Old Trip)')).toBeTruthy()
  })
})

describe('a panel with expenses in several currencies', () => {
  async function addMixedPanel() {
    const { db, state } = getTestDb()
    const [category] = await getCategoriesByRoute(db, state.personalRouteId)
    const panel = await createPanel(db, state.personalRouteId, 'Trip', 'JPY', 5)
    for (const [amount, currency] of [
      [1000, 'USD'],
      [50000, 'JPY'],
    ] as const) {
      await createExpense(db, {
        panelId: panel.id,
        categoryId: category.id,
        amount,
        currency,
        date: '2026-01-15',
      })
    }
    return panel
  }

  it('adds them up in the panel’s currency', async () => {
    // #given
    await upsertExchangeRates(getTestDb().db, 'USD', '2026-01-15', { JPY: 150 })
    const panel = await addMixedPanel()

    // #when
    renderWithProviders(<App />, `/personal/panel/${panel.id}?month=2026-01`)

    // #then
    expect(await screen.findByText('¥2,000')).toBeTruthy()
    fireEvent.mouseEnter(screen.getByText('Jan').parentElement!)
    expect(screen.getAllByText('¥2,000')).toHaveLength(2)
  })

  it('says what is left out while there is no exchange rate', async () => {
    const panel = await addMixedPanel()
    renderWithProviders(<App />, `/personal/panel/${panel.id}?month=2026-01`)
    expect(await screen.findByText(/Excludes 1 amount in USD/)).toBeTruthy()
  })
})

describe('quick capture after a panel changes', () => {
  async function choose(...actions: string[]) {
    fireEvent.click(await screen.findByRole('button', { name: 'Panel actions' }))
    for (const action of actions) fireEvent.click(await screen.findByText(action))
  }

  async function capture(line: string) {
    fireEvent.click(screen.getAllByText('Dashboard')[0])
    fireEvent.click((await screen.findAllByLabelText('Add expense'))[0])
    const input = await screen.findByLabelText(/Quick capture/)
    fireEvent.change(input, { target: { value: line } })
    fireEvent.submit(input.closest('form')!)
  }

  it('saves to the new default panel', async () => {
    // #given
    const { db, state } = getTestDb()
    const trip = await createPanel(db, state.personalRouteId, 'Trip', 'EUR', 5)
    renderWithProviders(<App />, `/personal/panel/${trip.id}`)
    await choose('Set as default')
    await screen.findByText('Default')

    // #when
    await capture('4.50 coffee #meals')

    // #then
    await waitFor(async () => {
      expect(await db.query('SELECT panel_id, currency FROM expenses')).toEqual([
        { panel_id: trip.id, currency: 'EUR' },
      ])
    })
  })

  it('still saves after the default panel is deleted', async () => {
    // #given
    const { db, state } = getTestDb()
    const [daily] = await getPanelsByRoute(db, state.personalRouteId)
    const trip = await createPanel(db, state.personalRouteId, 'Trip', 'USD', 5)
    renderWithProviders(<App />, `/personal/panel/${daily.id}`)
    await choose('Delete panel', 'Delete panel and all expenses')
    await waitFor(async () => {
      expect(await db.query('SELECT id FROM panels WHERE id = ?', [daily.id])).toEqual([])
    })

    // #when
    await capture('4.50 coffee #meals')

    // #then
    await waitFor(async () => {
      expect(await db.query('SELECT panel_id FROM expenses')).toEqual([{ panel_id: trip.id }])
    })
  })
})

describe('the menu of a panel', () => {
  it.each([
    ['one-time', null, true],
    ['monthly', 'monthly' as const, false],
  ])('offers a %s panel as default: %s', async (_name, recurrence, offered) => {
    const { db, state } = getTestDb()
    const panel = await createPanel(db, state.personalRouteId, 'Extra', 'USD', 9, recurrence)
    renderWithProviders(<App />, `/personal/panel/${panel.id}`)
    fireEvent.click(await screen.findByRole('button', { name: 'Panel actions' }))
    expect(screen.queryByText('Set as default') !== null).toBe(offered)
  })
})

it('reads thousands separators in the expense editor', async () => {
  // #given
  const { db, state } = getTestDb()
  const [panel] = await getPanelsByRoute(db, state.personalRouteId)
  const [category] = await getCategoriesByRoute(db, state.personalRouteId)
  const expense = await createExpense(db, {
    panelId: panel.id,
    categoryId: category.id,
    amount: 1500,
    currency: 'USD',
    date: '2026-01-15',
    description: 'Corner Cafe',
  })
  renderWithProviders(<App />, `/personal/panel/${panel.id}?month=2026-01`)
  fireEvent.click(await screen.findByTitle('Open expense details'))

  const amount = await screen.findByLabelText('Amount (USD)')
  fireEvent.change(amount, { target: { value: '12,50' } })
  fireEvent.blur(amount)
  expect(screen.getByText(/1,234\.56/)).toBeTruthy()

  // #when
  fireEvent.change(amount, { target: { value: '1,250.00' } })
  fireEvent.click(screen.getByText('Save changes'))

  // #then
  await waitFor(async () => {
    const [saved] = await db.query('SELECT amount FROM expenses WHERE id = ?', [expense.id])
    expect(saved).toEqual({ amount: 125000 })
  })
})

describe('an expense the page does not show', () => {
  async function openWithExpense(panel: PanelRow, date: string) {
    const { db, state } = getTestDb()
    const [category] = await getCategoriesByRoute(db, state.personalRouteId)
    const expense = await createExpense(db, {
      panelId: panel.id,
      categoryId: category.id,
      amount: 1500,
      currency: 'USD',
      date,
      description: 'Corner Cafe',
    })
    if (panel.recurrence_type) await generateRecurringExpenses(db, '2026-02-10')
    vi.stubGlobal('matchMedia', () => ({
      matches: true,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }))
    return expense
  }

  async function press(keys: string) {
    await screen.findByTitle('Open expense details')
    await waitFor(() => {
      fireEvent.keyDown(document, { key: 'j' })
      expect(document.querySelector('[aria-current=true]')).toBeTruthy()
    })
    for (const key of keys) fireEvent.keyDown(document, { key })
  }

  const live = () => getTestDb().db.query('SELECT id FROM expenses WHERE deleted_at IS NULL')

  it('says when an expense was added to another month', async () => {
    // #given
    const { db, state } = getTestDb()
    const [daily] = await getPanelsByRoute(db, state.personalRouteId)
    renderWithProviders(<App />, `/personal/panel/${daily.id}?month=2026-01`)
    fireEvent.click(await screen.findByText('Add your first expense'))
    const [form] = screen.getAllByLabelText('Amount').map((input) => input.closest('form')!)

    // #when
    fireEvent.change(form.querySelector('[inputmode=decimal]')!, { target: { value: '9' } })
    fireEvent.change(form.querySelector('[type=date]')!, { target: { value: '2026-03-04' } })
    fireEvent.submit(form)

    // #then
    expect(await screen.findByText('Added expense · $9.00 for Mar 4, 2026')).toBeTruthy()
  })

  it('says that a duplicate was added for today, and can undo it', async () => {
    // #given
    const { db, state } = getTestDb()
    const [daily] = await getPanelsByRoute(db, state.personalRouteId)
    await openWithExpense(daily, '2026-01-15')
    renderWithProviders(<App />, `/personal/panel/${daily.id}?month=2026-01`)

    // #when
    await press('yy')

    // #then
    expect(await screen.findByText('Expense duplicated for today.')).toBeTruthy()
    expect(await live()).toHaveLength(2)
    fireEvent.click(screen.getByText('Undo'))
    await waitFor(async () => expect(await live()).toHaveLength(1))
  })

  it('duplicates a recurring charge into a one-time panel', async () => {
    // #given
    const { db, state } = getTestDb()
    const [daily, monthly] = await getPanelsByRoute(db, state.personalRouteId)
    await openWithExpense(monthly, '2026-01-05')
    renderWithProviders(<App />, `/personal/panel/${monthly.id}?month=2026-02`)

    // #when
    await press('yy')

    // #then
    await screen.findByText('Expense duplicated for today.')
    const copies = await db.query('SELECT source_expense_id FROM expenses WHERE panel_id = ?', [
      daily.id,
    ])
    expect(copies).toEqual([{ source_expense_id: null }])
    expect(await generateRecurringExpenses(db, '2026-03-31')).toBe(1)
  })

  it('duplicates nothing when only recurring panels could take it', async () => {
    // #given
    const { db, state } = getTestDb()
    const [daily, monthly] = await getPanelsByRoute(db, state.personalRouteId)
    await db.execute('UPDATE panels SET is_archived = 1 WHERE id = ?', [daily.id])
    await openWithExpense(monthly, '2026-01-05')
    renderWithProviders(<App />, `/personal/panel/${monthly.id}?month=2026-02`)
    const before = await live()

    // #when
    await press('yy')

    // #then
    expect(await screen.findByText(/one-time panel in USD/)).toBeTruthy()
    expect(await live()).toEqual(before)
  })

  it('updates the page opened before a delete is undone', async () => {
    // #given
    const { db, state } = getTestDb()
    const [daily] = await getPanelsByRoute(db, state.personalRouteId)
    await openWithExpense(daily, localDateString())
    renderWithProviders(<App />, `/personal/panel/${daily.id}`)
    await press('dd')
    const undo = await screen.findByText('Undo')
    fireEvent.click(screen.getAllByText('Personal')[0])
    fireEvent.click(await screen.findByText('Panels'))
    await screen.findByText('Daily')

    // #when
    fireEvent.click(undo)

    // #then
    await waitFor(() => expect(screen.getByText('1 expense')).toBeTruthy())
  })
})

describe('removing the first charge of a recurring series', () => {
  async function openFirstCharge() {
    const { db, state } = getTestDb()
    const [, monthly] = await getPanelsByRoute(db, state.personalRouteId)
    const [category] = await getCategoriesByRoute(db, state.personalRouteId)
    await createExpense(db, {
      panelId: monthly.id,
      categoryId: category.id,
      amount: 1500,
      currency: 'USD',
      date: '2026-01-05',
      description: 'Corner Cafe',
    })
    renderWithProviders(<App />, `/personal/panel/${monthly.id}?month=2026-01`)
    fireEvent.click(await screen.findByTitle('Open expense details'))
    fireEvent.click(await screen.findByText('Remove expense'))
  }

  const live = () => getTestDb().db.query('SELECT id FROM expenses WHERE deleted_at IS NULL')

  it('asks first, since no more charges are added after it', async () => {
    await openFirstCharge()
    expect(await screen.findByText(/no new charges will be added/)).toBeTruthy()
    expect(await live()).toHaveLength(1)
    fireEvent.click(screen.getByText('Remove and stop repeating'))
    await waitFor(async () => expect(await live()).toHaveLength(0))
  })

  it('keeps it on second thought', async () => {
    await openFirstCharge()
    fireEvent.click(await screen.findByText('Keep it'))
    expect(await live()).toHaveLength(1)
    expect(screen.getByText('Remove expense')).toBeTruthy()
  })
})
