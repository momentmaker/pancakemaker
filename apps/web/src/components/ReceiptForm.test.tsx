import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import type { ReceiptScan } from '@pancakemaker/shared'
import { useState, type ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getEditableExpense } from '../db/expense-actions.js'
import { createPanel, type ExpenseRow } from '../db/queries.js'
import { createReceipt, getReceipt } from '../db/receipts.js'
import { saveNewExpense } from '../db/save-expense.js'
import { ReceiptsProvider } from '../hooks/useReceipts.js'
import { UndoProvider } from '../hooks/useUndo.js'
import { useSync } from '../sync/SyncContext.js'
import { storeToken } from '../sync/api-client.js'
import { getTestDb, renderWithProviders, setupTestDb } from '../test-utils.js'
import { ReceiptForm } from './ReceiptForm.js'

const ID = '11111111-1111-4111-8111-111111111111'
const CONFIG = {
  receipts: true,
  scanning: true,
  limits: { scansPerMonth: 100, storageBytes: 1024 ** 3, fileBytes: 5 * 1024 ** 2 },
  usage: { scansThisMonth: 0, storageBytes: 0 },
}
const SCAN: ReceiptScan = {
  vendor: 'Corner Cafe',
  date: '2026-01-05',
  total: '12.50',
  currency: 'USD',
  sales_tax: null,
  description: 'Lunch',
  category: null,
  unclear: [],
}
let scanResponse: () => Response
let personal: string
let business: string
const onClose = vi.fn()

beforeEach(async () => {
  localStorage.clear()
  onClose.mockClear()
  const { db, state } = await setupTestDb()
  storeToken('test-token')
  URL.createObjectURL = vi.fn(() => 'blob:receipt')
  URL.revokeObjectURL = vi.fn()
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const url = new URL(String(input))
    if (url.hostname === 'api.frankfurter.dev') return new Response('{"rates":{"USD":0.0065}}')
    if (url.pathname === '/receipts/config') return new Response(JSON.stringify(CONFIG))
    if (url.pathname.endsWith('/scan')) return scanResponse()
    if (url.pathname.endsWith('/file')) return new Response('file')
    if (url.pathname === '/sync/pull')
      return new Response('{"entries":[],"has_more":false,"server_timestamp":"x"}')
    return new Response('{"ok":true}')
  })
  const firstCategory = async (routeId: string): Promise<string> => {
    const [row] = await db.query<{ name: string }>(
      'SELECT name FROM categories WHERE route_id = ? ORDER BY sort_order',
      [routeId],
    )
    return row.name
  }
  personal = await firstCategory(state.personalRouteId)
  business = await firstCategory(state.businessRouteId)
  await createReceipt(db, state.userId, {
    id: ID,
    expenseKey: null,
    contentType: 'image/jpeg',
    byteSize: 4,
  })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

async function open(scan: Partial<ReceiptScan> = {}): Promise<HTMLInputElement> {
  scanResponse = () => new Response(JSON.stringify({ status: 'done', scan: { ...SCAN, ...scan } }))
  return openForm()
}

function ReceiptsVersion(): ReactNode {
  return <output>{useSync().tableVersions['receipts'] ?? 0}</output>
}

function Closable(): ReactNode {
  const [open, setOpen] = useState(true)
  return (
    <>
      {open && <ReceiptForm id={ID} scanning onClose={onClose} />}
      <button onClick={() => setOpen(false)}>Leave</button>
    </>
  )
}

async function addMatchingExpense(): Promise<void> {
  const { db, state } = getTestDb()
  const [panel] = await db.query<{ id: string }>(
    'SELECT id FROM panels WHERE route_id = ? AND is_default = 1',
    [state.businessRouteId],
  )
  const [category] = await db.query<{ id: string }>(
    'SELECT id FROM categories WHERE route_id = ?',
    [state.businessRouteId],
  )
  await saveNewExpense(db, state.userId, {
    panelId: panel.id,
    categoryId: category.id,
    amount: 1250,
    currency: 'USD',
    date: '2026-01-05',
  })
}

function show(): void {
  renderWithProviders(
    <UndoProvider>
      <ReceiptsProvider>
        <Closable />
        <ReceiptsVersion />
      </ReceiptsProvider>
    </UndoProvider>,
  )
}

async function openForm(): Promise<HTMLInputElement> {
  show()
  return (await screen.findByLabelText(/^Amount/)) as HTMLInputElement
}

function choose(name: string, routeMark: 'p' | 'b'): void {
  fireEvent.click(screen.getByLabelText('Category'))
  const option = screen
    .getAllByRole('option', { hidden: true })
    .find((o) => o.textContent === `${name}${routeMark}`)
  fireEvent.click(option!)
}

const add = (): boolean =>
  fireEvent.click(screen.getByRole('button', { name: 'Add', hidden: true }))

async function savedExpenses(): Promise<ExpenseRow[]> {
  return getTestDb().db.query<ExpenseRow>('SELECT * FROM expenses')
}

describe('ReceiptForm', () => {
  it('prefills the form and saves nothing until Add', async () => {
    // #when
    const amount = await open({ category: `Business / ${business}` })

    // #then
    expect(amount.value).toBe('12.50')
    expect((screen.getByLabelText('Date') as HTMLInputElement).value).toBe('2026-01-05')
    expect((screen.getByLabelText('Description') as HTMLInputElement).value).toBe(
      'Corner Cafe · Lunch',
    )
    expect(await savedExpenses()).toEqual([])
  })

  it('saves the expense and attaches the receipt', async () => {
    // #given
    await open({ category: `Business / ${business}` })

    // #when
    add()

    // #then
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    const [expense] = await savedExpenses()
    expect(expense).toMatchObject({ amount: 1250, currency: 'USD', date: '2026-01-05' })
    expect((await getReceipt(getTestDb().db, ID))?.expense_key).toBe(expense.id)
  })

  it('asks for a category instead of guessing one', async () => {
    // #when
    await open()

    // #then
    const button = screen.getByRole('button', { name: 'Add', hidden: true })
    expect((button as HTMLButtonElement).disabled).toBe(true)
  })

  it('points out fields that were hard to read', async () => {
    // #when
    await open({ unclear: ['total'], date: null })

    // #then
    expect(screen.getByText('Check the amount. It was hard to read.')).toBeTruthy()
    expect(screen.getByText('Check the date. It was hard to read.')).toBeTruthy()
  })

  it('changes the amount when a category switch changes the currency', async () => {
    // #given
    const { db, state } = getTestDb()
    await createPanel(db, state.businessRouteId, 'Japan', 'JPY', 5)
    const amount = await open({
      total: '1200',
      currency: 'JPY',
      category: `Business / ${business}`,
    })
    const inYen = amount.value

    // #when
    choose(personal, 'p')

    // #then
    expect(inYen).toBe('1200.00')
    expect(amount.value).toBe('7.80')
    expect(screen.getByLabelText('Amount (USD)')).toBeTruthy()
    expect(screen.getByText(/Estimated. Change it to what your card was charged./)).toBeTruthy()
  })

  it('leaves the amount empty when there is no exchange rate', async () => {
    // #given
    const answer = vi.mocked(fetch).getMockImplementation()!
    vi.mocked(fetch).mockImplementation(async (input, init) =>
      String(input).includes('frankfurter')
        ? new Response('{}', { status: 404 })
        : answer(input, init),
    )

    // #when
    const amount = await open({
      total: '900',
      currency: 'XAF',
      category: `Business / ${business}`,
    })

    // #then
    expect(amount.value).toBe('')
    expect(screen.getByText(/Enter what your card was charged/)).toBeTruthy()
  })

  it('attaches to a matching expense without changing it', async () => {
    // #given
    const { db, state } = getTestDb()
    const [panel] = await db.query<{ id: string }>(
      'SELECT id FROM panels WHERE route_id = ? AND is_default = 1',
      [state.businessRouteId],
    )
    const [category] = await db.query<{ id: string }>(
      'SELECT id FROM categories WHERE route_id = ?',
      [state.businessRouteId],
    )
    const existing = await saveNewExpense(db, state.userId, {
      panelId: panel.id,
      categoryId: category.id,
      amount: 1250,
      currency: 'USD',
      date: '2026-01-07',
      description: 'Team lunch',
    })
    const before = await getEditableExpense(db, state.userId, existing.id)
    await open()

    // #when
    fireEvent.click(screen.getByRole('button', { name: /Attach to this expense/, hidden: true }))

    // #then
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect((await getReceipt(db, ID))?.expense_key).toBe(existing.id)
    expect(await getEditableExpense(db, state.userId, existing.id)).toEqual(before)
    expect(await savedExpenses()).toHaveLength(1)
  })

  it.each([
    ['an unreadable receipt', 200, { status: 'unreadable' }, 'Couldn’t read this one'],
    [
      'a used-up limit',
      429,
      { error: 'You’ve used this month’s scans', code: 'scan_limit' },
      'You’ve used this month’s scans',
    ],
    [
      'a failed scan',
      503,
      { error: 'Scanning isn’t working right now', code: 'scan_unavailable' },
      'Scanning isn’t working right now',
    ],
  ])('opens empty and says why for %s', async (_name, status, body, message) => {
    // #given
    scanResponse = () => new Response(JSON.stringify(body), { status })

    // #when
    const amount = await openForm()

    // #then
    expect(amount.value).toBe('')
    expect(screen.getByText(new RegExp(message))).toBeTruthy()
  })

  it('attaches only once when the button is tapped twice', async () => {
    // #given
    await addMatchingExpense()
    await open()
    const attach = screen.getByRole('button', { name: /Attach to this expense/, hidden: true })

    // #when
    fireEvent.click(attach)
    fireEvent.click(attach)

    // #then
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('can’t also add the expense while it is attaching', async () => {
    // #given
    await addMatchingExpense()
    await open({ category: `Business / ${business}` })

    // #when
    fireEvent.click(screen.getByRole('button', { name: /Attach to this expense/, hidden: true }))
    add()

    // #then
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(await savedExpenses()).toHaveLength(1)
  })

  it('keeps the scan and tells other views when closed mid-scan', async () => {
    // #given
    let finish!: (response: Response) => void
    const pending = new Promise<Response>((resolve) => {
      finish = resolve
    })
    const answer = vi.mocked(fetch).getMockImplementation()!
    vi.mocked(fetch).mockImplementation(async (input, init) =>
      String(input).endsWith('/scan') ? pending : answer(input, init),
    )
    show()
    await waitFor(() =>
      expect(fetch).toHaveBeenCalledWith(expect.stringContaining('/scan'), expect.anything()),
    )
    fireEvent.click(screen.getByText('Leave'))

    // #when
    finish(new Response(JSON.stringify({ status: 'done', scan: SCAN })))

    // #then
    await waitFor(async () =>
      expect((await getReceipt(getTestDb().db, ID))?.scan_status).toBe('done'),
    )
    await waitFor(() => expect(screen.getByRole('status').textContent).not.toBe('0'))
    expect(await savedExpenses()).toEqual([])
  })
})
