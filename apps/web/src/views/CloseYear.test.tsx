import type { ReactNode } from 'react'
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createExpense,
  createPanel,
  getCategoriesByRoute,
  getPanelsByRoute,
  type ExpenseRow,
} from '@pancakemaker/ledger/queries'
import { tagExpense } from '@pancakemaker/ledger/lenses'
import { createReceipt } from '@pancakemaker/ledger/receipts'
import { getTaxExpenses } from '@pancakemaker/ledger/tax-expenses'
import { ReceiptsContext, type ReceiptsContextValue } from '../hooks/useReceipts.js'
import { UndoProvider } from '../hooks/useUndo.js'
import type { TaxPackRun } from '../lib/tax-pack/make-tax-pack.js'
import { testPack } from '../lib/tax-pack/test-pack.js'
import { getTestDb, renderWithProviders, setupTestDb } from '../test-utils.js'

const openEditor = vi.fn()
vi.mock('../hooks/useExpenseEditor', () => ({ useExpenseEditor: () => openEditor }))

let runs: TaxPackRun[]
vi.mock('../lib/tax-pack/make-tax-pack', () => ({
  makeTaxPack: async (run: TaxPackRun) => {
    runs.push(run)
  },
}))
vi.mock('../lib/export', async (original) => ({
  ...(await original<object>()),
  downloadFile: vi.fn(),
}))

const { CloseYear } = await import('./CloseYear.js')

const YEAR = '2025'
const STORES_RECEIPTS = { signedIn: true, waiting: [] } as unknown as ReceiptsContextValue

function show(year = YEAR, receipts: ReceiptsContextValue | null = STORES_RECEIPTS): void {
  const page: ReactNode = (
    <UndoProvider>
      <ReceiptsContext.Provider value={receipts}>
        <Routes>
          <Route path="/year/:year/close" element={<CloseYear />} />
        </Routes>
      </ReceiptsContext.Provider>
    </UndoProvider>
  )
  renderWithProviders(page, `/year/${year}/close`)
}

interface Spent {
  date?: string
  amount?: number
  route?: 'personal' | 'business'
  currency?: string
}

async function spend(name: string, spent: Spent = {}): Promise<ExpenseRow> {
  const { date = `${YEAR}-03-05`, amount = 1000, route = 'business', currency = 'USD' } = spent
  const { db, state } = getTestDb()
  const routeId = route === 'personal' ? state.personalRouteId : state.businessRouteId
  const [panel] = await getPanelsByRoute(db, routeId)
  const [category] = await getCategoriesByRoute(db, routeId)
  const place = { panelId: panel.id, categoryId: category.id }
  return createExpense(db, { ...place, amount, currency, date, description: name })
}

async function attach(expense: ExpenseRow): Promise<void> {
  const { db, state } = getTestDb()
  await createReceipt(db, state.userId, {
    id: `receipt-${expense.id}`,
    expenseKey: expense.id,
    contentType: 'image/jpeg',
    byteSize: 100,
  })
}

async function tagsOf(id: string): Promise<string[]> {
  const rows = await getTestDb().db.query<{ name: string }>(
    `SELECT t.name FROM expense_tags et JOIN tags t ON t.id = et.tag_id
     WHERE et.expense_id = ? ORDER BY 1`,
    [id],
  )
  return rows.map(({ name }) => name)
}

const step = async (name: string): Promise<HTMLElement> =>
  (await screen.findByRole('heading', { name })).closest('details')!

const itemsOf = (element: HTMLElement): HTMLElement[] => within(element).queryAllByRole('listitem')

beforeEach(async () => {
  openEditor.mockClear()
  runs = []
  await setupTestDb()
})

afterEach(() => {
  cleanup()
  localStorage.clear()
  vi.restoreAllMocks()
})

describe('the page to close a year', () => {
  it('says what it covers and how many steps are left', async () => {
    // #given
    await spend('Example Hotel')
    const { db, state } = getTestDb()
    const phone = await spend('Phone', { route: 'personal', amount: 4000 })
    await tagExpense(db, state.userId, phone.id, ['deductible', 'no-receipt'])
    await spend('Gym', { route: 'personal' })

    // #when
    show()

    // #then
    expect(await screen.findByRole('heading', { name: 'Close 2025' })).toBeTruthy()
    expect(await screen.findByText('2 expenses, 1 step left')).toBeTruthy()
  })

  it('says so when a year has nothing to close', async () => {
    await spend('Gym', { route: 'personal' })
    show()
    expect(await screen.findByText(/No Business expenses in 2025/)).toBeTruthy()
  })

  it.each(['x', '2999'])('goes to the running year instead of %s', async (year) => {
    show(year)
    const thisYear = new Date().getFullYear()
    expect(await screen.findByRole('heading', { name: `Close ${thisYear}` })).toBeTruthy()
  })

  it('says how much is still to come while the year runs', async () => {
    // #given
    const { db, state } = getTestDb()
    const thisYear = new Date().getFullYear()
    const panel = await createPanel(db, state.businessRouteId, 'Bills', 'USD', 9, 'annual')
    const [category] = await getCategoriesByRoute(db, state.businessRouteId)
    await createExpense(db, {
      panelId: panel.id,
      categoryId: category.id,
      amount: 1000,
      currency: 'USD',
      date: `${thisYear - 1}-12-31`,
    })
    await spend('Example Hotel', { date: `${thisYear}-01-01` })

    // #when
    show(String(thisYear))

    // #then
    expect(
      await screen.findByText(`${thisYear} isn’t over yet. 1 recurring charge is still to come.`),
    ).toBeTruthy()
  })
})

describe('missing receipts', () => {
  it('lists what has none, the most expensive first', async () => {
    // #given
    await spend('Corner Cafe', { amount: 500 })
    await spend('Example Hotel', { amount: 90000 })
    await attach(await spend('Example Airline', { amount: 70000 }))

    // #when
    show()

    // #then
    const items = itemsOf(await step('Missing receipts'))
    expect(items.map((item) => item.textContent)).toEqual([
      expect.stringContaining('Example Hotel'),
      expect.stringContaining('Corner Cafe'),
    ])
  })

  it('opens an expense in the editor', async () => {
    const { id } = await spend('Example Hotel')
    show()
    const missing = await step('Missing receipts')
    fireEvent.click(within(missing).getByRole('button', { name: /Example Hotel.*\$10\.00/ }))
    expect(openEditor).toHaveBeenCalledWith(id)
  })

  it('settles one that never had a receipt, and moves on to the next', async () => {
    // #given
    const fee = await spend('Bank fee', { amount: 1600 })
    await spend('Corner Cafe', { amount: 500 })
    show()
    const missing = await step('Missing receipts')

    // #when
    fireEvent.click(
      within(missing).getByRole('button', { name: 'There is no receipt for Bank fee' }),
    )

    // #then
    await waitFor(() => expect(itemsOf(missing)).toHaveLength(1))
    expect(await tagsOf(fee.id)).toEqual(['no-receipt'])
    expect(document.activeElement).toBe(itemsOf(missing)[0])
  })

  it('can take that back', async () => {
    // #given
    const fee = await spend('Bank fee')
    show()
    fireEvent.click(await screen.findByRole('button', { name: 'There is no receipt for Bank fee' }))
    await waitFor(async () => expect(await tagsOf(fee.id)).toEqual(['no-receipt']))

    // #when
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }))

    // #then
    await waitFor(async () => expect(await tagsOf(fee.id)).toEqual([]))
    expect(
      await screen.findByRole('button', { name: 'There is no receipt for Bank fee' }),
    ).toBeTruthy()
  })

  it('shows ten first', async () => {
    for (let i = 0; i < 12; i++) await spend(`Shop ${i}`, { amount: 100 + i })
    show()
    const missing = await step('Missing receipts')
    expect(itemsOf(missing)).toHaveLength(10)
    fireEvent.click(within(missing).getByRole('button', { name: 'Show all 12' }))
    expect(itemsOf(missing)).toHaveLength(12)
  })

  it('leaves out one whose receipt is still uploading', async () => {
    const { id } = await spend('Example Hotel')
    const waiting = [{ id: 'r1', expenseKey: id }]
    show(YEAR, { ...STORES_RECEIPTS, waiting } as unknown as ReceiptsContextValue)
    expect(within(await step('Missing receipts')).getByText('Done')).toBeTruthy()
  })

  it.each([
    ['signed out', { ...STORES_RECEIPTS, signedIn: false }, /Sign in under Cloud Sync/],
    ['without storage for receipts', null, /This server doesn’t store receipts/],
  ])('says why receipts aren’t checked %s', async (_when, receipts, reason) => {
    await spend('Example Hotel')
    show(YEAR, receipts)
    expect(await screen.findByText(reason)).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Missing receipts' })).toBeNull()
    expect(screen.queryByRole('heading', { name: 'Receipts to review' })).toBeNull()
  })
})

it('counts the receipts to review, whatever their year', async () => {
  // #given
  await spend('Example Hotel')
  const { db, state } = getTestDb()
  const file = { contentType: 'image/jpeg', byteSize: 100 } as const
  await createReceipt(db, state.userId, { id: 'loose', expenseKey: null, ...file })

  // #when
  show()

  // #then
  const link = await screen.findByRole('link', { name: '1 receipt isn’t on an expense yet' })
  expect(link.getAttribute('href')).toBe('/receipts')
})

describe('possible duplicates', () => {
  async function twoAlike(): Promise<{ earlier: ExpenseRow; later: ExpenseRow }> {
    const earlier = await spend('Example Hotel')
    const later = await spend('hotel', { date: `${YEAR}-03-07` })
    await attach(later)
    return { earlier, later }
  }

  it('shows both with their dates and whether they have a receipt', async () => {
    await twoAlike()
    show()
    const [pair] = itemsOf(await step('Possible duplicates'))
    expect(pair.textContent).toMatch(/Example Hotel.*Mar 5, 2025.*No receipt/)
    expect(pair.textContent).toMatch(/hotel.*Mar 7, 2025.*Has a receipt/)
  })

  it('keeps both', async () => {
    // #given
    const { earlier, later } = await twoAlike()
    show()
    const duplicates = await step('Possible duplicates')

    // #when
    fireEvent.click(within(duplicates).getByRole('button', { name: /^Keep both/ }))

    // #then
    await waitFor(() => expect(within(duplicates).getByText('Done')).toBeTruthy())
    expect([await tagsOf(earlier.id), await tagsOf(later.id)]).toEqual([[], ['not-duplicate']])
  })

  it('deletes one, and can take that back', async () => {
    // #given
    await twoAlike()
    show()
    const duplicates = await step('Possible duplicates')

    // #when
    fireEvent.click(
      within(duplicates).getByRole('button', { name: 'Delete Example Hotel, Mar 5, 2025' }),
    )
    await waitFor(() => expect(within(duplicates).getByText('Done')).toBeTruthy())
    fireEvent.click(await screen.findByRole('button', { name: 'Undo' }))

    // #then
    await waitFor(() => expect(itemsOf(duplicates).length).toBeGreaterThan(0))
  })

  it('opens the first charge of a running series instead of deleting it', async () => {
    // #given
    const { db, state } = getTestDb()
    const panel = await createPanel(db, state.businessRouteId, 'Bills', 'USD', 9, 'annual')
    const [category] = await getCategoriesByRoute(db, state.businessRouteId)
    const { id } = await createExpense(db, {
      panelId: panel.id,
      categoryId: category.id,
      amount: 1000,
      currency: 'USD',
      date: `${YEAR}-03-04`,
      description: 'Example Domain',
    })
    await spend('Example Hotel')
    show()

    // #when
    fireEvent.click(await screen.findByRole('button', { name: /^Delete Example Domain/ }))

    // #then
    await waitFor(() => expect(openEditor).toHaveBeenCalledWith(id))
    const [row] = await db.query('SELECT deleted_at FROM expenses WHERE id = ?', [id])
    expect(row).toEqual({ deleted_at: null })
  })
})

it('lists expenses without a name, and opens them', async () => {
  const { id } = await spend('')
  show()
  const unnamed = await step('Expenses without a name')
  fireEvent.click(within(unnamed).getByRole('button', { name: /\$10\.00/ }))
  expect(openEditor).toHaveBeenCalledWith(id)
})

describe('missing exchange rates', () => {
  it('are a step only when there are any', async () => {
    await spend('Example Hotel')
    show()
    await step('Missing receipts')
    expect(screen.queryByRole('heading', { name: 'Missing exchange rates' })).toBeNull()
  })

  it('lists the expenses in such a currency', async () => {
    await spend('Example Hotel', { currency: 'XYZ' })
    show()
    expect(itemsOf(await step('Missing exchange rates'))).toHaveLength(1)
  })
})

describe('the Tax Pack of the year', () => {
  async function savePack(): Promise<void> {
    fireEvent.click(await screen.findByRole('button', { name: 'Make Tax Pack' }))
    const { db, state } = getTestDb()
    const expenses = await getTaxExpenses(db, state.userId)
    act(() =>
      runs.at(-1)!.show({
        name: 'ready',
        pack: {
          contents: testPack(expenses, { range: runs.at(-1)!.range }),
          expenses,
          file: { size: 100 } as Blob,
          unsynced: false,
          noFileAccess: null,
        },
      }),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
  }

  it('is made for the whole year, also with steps left', async () => {
    await spend('Example Hotel')
    show()
    fireEvent.click(await screen.findByRole('button', { name: 'Make Tax Pack' }))
    expect(runs[0].range).toEqual({ from: '2025-01-01', to: '2025-12-31' })
  })

  it('says when it was made', async () => {
    await spend('Example Hotel')
    show()
    await savePack()
    expect(await screen.findByText(/^You made a pack on .* Nothing changed since\.$/)).toBeTruthy()
  })

  it('says how many expenses changed since', async () => {
    // #given
    await spend('Example Hotel')
    show()
    await savePack()

    // #when
    fireEvent.click(
      await screen.findByRole('button', { name: 'There is no receipt for Example Hotel' }),
    )

    // #then
    expect(
      await screen.findByText(/^1 expense changed since the pack you made on .*\.$/),
    ).toBeTruthy()
  })
})
