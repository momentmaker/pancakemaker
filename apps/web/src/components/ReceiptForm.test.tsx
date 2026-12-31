import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import type { ReceiptScan } from '@pancakemaker/shared'
import { useState, type ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getEditableExpense } from '@pancakemaker/ledger/expense-actions'
import { createPanel, type ExpenseRow } from '@pancakemaker/ledger/queries'
import { changeReceipt, createReceipt, getReceipt } from '@pancakemaker/ledger/receipts'
import { saveNewExpense } from '@pancakemaker/ledger/save-expense'
import { ReceiptsProvider } from '../hooks/useReceipts.js'
import { UndoProvider } from '../hooks/useUndo.js'
import { openPdf } from '../lib/open-pdf.js'
import { useSync } from '../sync/SyncContext.js'
import { storeToken } from '../sync/api-client.js'
import { linkReceipt, uploadWaitingReceipts } from '../sync/receipt-upload.js'
import { waitingReceipts } from '../sync/waiting-receipts.js'
import { getTestDb, renderWithProviders, setupTestDb } from '../test-utils.js'
import { ReceiptForm } from './ReceiptForm.js'

vi.mock('../lib/open-pdf.js', () => ({ openPdf: vi.fn(), loadWorker: async () => {} }))
vi.mock('../sync/receipt-upload.js', async (importActual) => {
  const actual = await importActual<typeof import('../sync/receipt-upload.js')>()
  return { ...actual, linkReceipt: vi.fn(actual.linkReceipt) }
})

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
let uploadResponse: () => Response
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
  await waitingReceipts.remove(ID)
  uploadResponse = () => new Response('{"ok":true}')
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(String(input))
    if (url.hostname === 'api.frankfurter.dev') return new Response('{"rates":{"USD":0.0065}}')
    if (url.pathname === '/receipts/config') return new Response(JSON.stringify(CONFIG))
    if (init?.method === 'PUT') return uploadResponse()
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

function Closable({ scanning }: { scanning: boolean }): ReactNode {
  const [open, setOpen] = useState(true)
  return (
    <>
      {open && <ReceiptForm id={ID} scanning={scanning} onClose={onClose} />}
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

function show(scanning = true): void {
  renderWithProviders(
    <UndoProvider>
      <ReceiptsProvider>
        <Closable scanning={scanning} />
        <ReceiptsVersion />
      </ReceiptsProvider>
    </UndoProvider>,
  )
}

async function openForm(scanning = true): Promise<HTMLInputElement> {
  show(scanning)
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

const type = (field: HTMLInputElement, value: string): boolean =>
  fireEvent.change(field, { target: { value } })

const attach = (): boolean =>
  fireEvent.click(screen.getByRole('button', { name: /Attach to this expense/, hidden: true }))

async function leaveWaiting(): Promise<void> {
  const { db, state } = getTestDb()
  await db.execute('DELETE FROM receipts')
  uploadResponse = () => {
    throw new TypeError('offline')
  }
  await waitingReceipts.put({
    id: ID,
    userId: state.userId,
    expenseKey: null,
    contentType: 'image/jpeg',
    bytes: new ArrayBuffer(4),
    createdAt: new Date().toISOString(),
  })
}

async function fillByHand(amount: HTMLInputElement): Promise<void> {
  type(amount, '8.00')
  choose(business, 'b')
  add()
}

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

  describe('beside a PDF', () => {
    const marks = (): HTMLElement[] => screen.queryAllByTestId('amount-mark')

    function hasText(text: string): void {
      const box = { left: 0, top: 0, width: 0.1, height: 0.1 }
      vi.mocked(openPdf).mockResolvedValue({
        pages: [
          {
            width: 1,
            height: 1,
            texts: async () => [{ text, box }],
            draw: () => ({ done: Promise.resolve(), cancel: () => {} }),
          },
        ],
        close: () => {},
      })
      const answer = vi.mocked(fetch).getMockImplementation()!
      vi.mocked(fetch).mockImplementation(async (input, init) =>
        String(input).endsWith('/file')
          ? new Response('%PDF-1.7', { headers: { 'Content-Type': 'application/pdf' } })
          : answer(input, init),
      )
    }

    it('marks the amount as it is typed', async () => {
      // #given
      hasText('$8.00')
      scanResponse = () => new Response('{"status":"unreadable"}')
      const amount = await openForm()
      await waitFor(() => expect(openPdf).toHaveBeenCalled())
      const before = marks().length

      // #when
      type(amount, '8.00')

      // #then
      expect(before).toBe(0)
      await waitFor(() => expect(marks()).toHaveLength(1))
    })

    it('marks the receipt’s own total when the expense is in another currency', async () => {
      // #given
      hasText('¥1,200')

      // #when
      const amount = await open({
        total: '1200',
        currency: 'JPY',
        category: `Business / ${business}`,
      })

      // #then
      expect(amount.value).toBe('7.80')
      await waitFor(() => expect(marks()).toHaveLength(1))
    })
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

  it('clears a typed amount when the currency changes', async () => {
    // #given
    const { db, state } = getTestDb()
    await createPanel(db, state.businessRouteId, 'Japan', 'JPY', 5)
    const amount = await open({
      total: null,
      currency: 'JPY',
      category: `Business / ${business}`,
    })
    type(amount, '1200')

    // #when
    choose(personal, 'p')

    // #then
    expect(amount.value).toBe('')
    expect(screen.getByLabelText('Amount (USD)')).toBeTruthy()
    expect(screen.getByText('Enter what your card was charged.')).toBeTruthy()
  })

  it('doesn’t bring back a total the user corrected', async () => {
    // #given
    const { db, state } = getTestDb()
    await createPanel(db, state.businessRouteId, 'Japan', 'JPY', 5)
    const amount = await open({
      total: '1200',
      currency: 'JPY',
      category: `Business / ${business}`,
    })
    type(amount, '1300')
    choose(personal, 'p')
    const afterFirstSwitch = amount.value

    // #when
    choose(business, 'b')

    // #then
    expect([afterFirstSwitch, amount.value]).toEqual(['', ''])
  })

  it('stops calling an amount estimated once it is edited', async () => {
    // #given
    const { db, state } = getTestDb()
    await createPanel(db, state.businessRouteId, 'Japan', 'JPY', 5)
    const amount = await open({
      total: '1200',
      currency: 'JPY',
      category: `Business / ${business}`,
    })
    choose(personal, 'p')

    // #when
    type(amount, '8.10')

    // #then
    expect(screen.queryByText(/Estimated/)).toBeNull()
    expect(screen.getByText('Enter what your card was charged.')).toBeTruthy()
  })

  it('names no currency until one is known, and keeps what was typed', async () => {
    // #given
    const amount = await open({ total: null, currency: null })
    const label = screen.queryByLabelText('Amount')
    type(amount, '8.00')

    // #when
    choose(business, 'b')

    // #then
    expect(label).toBe(amount)
    expect(screen.getByLabelText('Amount (USD)')).toBe(amount)
    expect(amount.value).toBe('8.00')
  })

  it('says the receipt wasn’t attached, with nothing to undo', async () => {
    // #given
    vi.mocked(linkReceipt).mockRejectedValueOnce(new Error('disk full'))
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    await open({ category: `Business / ${business}` })

    // #when
    add()

    // #then
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect(
      screen.getByText('Expense added. Its receipt is still in Receipts to review.'),
    ).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Undo', hidden: true })).toBeNull()
    expect(await savedExpenses()).toHaveLength(1)
    expect(logged).toHaveBeenCalledTimes(1)
  })

  const OTHER_EXPENSE = 'other-expense'
  const ELSEWHERE = [
    [
      'attached',
      { expense_key: OTHER_EXPENSE },
      'This receipt is already attached to an expense, so nothing was saved.',
    ],
    [
      'removed',
      { deleted_at: '2026-01-06T00:00:00.000Z' },
      'This receipt was removed, so nothing was saved.',
    ],
  ] as const

  async function addOtherExpense(): Promise<void> {
    const { db } = getTestDb()
    await addMatchingExpense()
    await db.execute("UPDATE expenses SET id = ?, amount = 700, date = '2025-06-01'", [
      OTHER_EXPENSE,
    ])
  }

  it('adds an expense for a receipt whose own expense is gone', async () => {
    // #given
    const { db, state } = getTestDb()
    await changeReceipt(db, state.userId, ID, { expense_key: OTHER_EXPENSE })
    await open({ category: `Business / ${business}` })

    // #when
    add()

    // #then
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    const [expense] = await savedExpenses()
    expect((await getReceipt(db, ID))?.expense_key).toBe(expense.id)
  })

  it('puts such a receipt back as it was when attaching it is undone', async () => {
    // #given
    const { db, state } = getTestDb()
    await changeReceipt(db, state.userId, ID, { expense_key: OTHER_EXPENSE })
    await addMatchingExpense()
    await open()

    // #when
    attach()
    fireEvent.click(await screen.findByRole('button', { name: 'Undo', hidden: true }))

    // #then
    await waitFor(async () => expect((await getReceipt(db, ID))?.expense_key).toBe(OTHER_EXPENSE))
  })

  it.each(ELSEWHERE)(
    'doesn’t add an expense for a receipt %s elsewhere meanwhile',
    async (_how, change, message) => {
      // #given
      const { db, state } = getTestDb()
      await addOtherExpense()
      await open({ category: `Business / ${business}` })
      await changeReceipt(db, state.userId, ID, change)
      const before = await getReceipt(db, ID)

      // #when
      add()

      // #then
      expect(await screen.findByText(message)).toBeTruthy()
      expect((await savedExpenses()).map((expense) => expense.id)).toEqual([OTHER_EXPENSE])
      expect(await getReceipt(db, ID)).toEqual(before)
      expect(onClose).not.toHaveBeenCalled()
    },
  )

  it.each(ELSEWHERE)(
    'doesn’t attach a receipt %s elsewhere meanwhile',
    async (_how, change, message) => {
      // #given
      const { db, state } = getTestDb()
      await addOtherExpense()
      await addMatchingExpense()
      await open()
      await changeReceipt(db, state.userId, ID, change)
      const before = await getReceipt(db, ID)

      // #when
      attach()

      // #then
      expect(await screen.findByText(message)).toBeTruthy()
      expect(await getReceipt(db, ID)).toEqual(before)
      expect(screen.queryByText('Receipt attached')).toBeNull()
      expect(onClose).not.toHaveBeenCalled()
    },
  )

  it('keeps details another device confirmed meanwhile', async () => {
    // #given
    const { db, state } = getTestDb()
    await open({ unclear: ['date'], category: `Business / ${business}` })
    await changeReceipt(db, state.userId, ID, { receipt_date: '2026-01-03', unclear: '[]' })

    // #when
    add()

    // #then
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    expect((await getReceipt(db, ID))?.receipt_date).toBe('2026-01-03')
  })

  it('adds the expense while the file is still waiting', async () => {
    // #given
    await leaveWaiting()
    const amount = await openForm()

    // #when
    await fillByHand(amount)

    // #then
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    const [expense] = await savedExpenses()
    expect((await waitingReceipts.get(ID))?.expenseKey).toBe(expense.id)
  })

  it('attaches and confirms a file that finished uploading meanwhile', async () => {
    // #given
    const { db, state } = getTestDb()
    await leaveWaiting()
    const amount = await openForm()
    uploadResponse = () => new Response('{"ok":true}')
    // The app may still be sending it from when it was offline.
    await uploadWaitingReceipts(db, state.userId, { retry: true })

    // #when
    await fillByHand(amount)

    // #then
    await waitFor(() => expect(onClose).toHaveBeenCalled())
    const [expense] = await savedExpenses()
    expect(await getReceipt(db, ID)).toMatchObject({ expense_key: expense.id, total: 800 })
  })

  it('saves nothing for a waiting file that was removed meanwhile', async () => {
    // #given
    await leaveWaiting()
    const amount = await openForm()
    await waitingReceipts.remove(ID)

    // #when
    await fillByHand(amount)

    // #then
    expect(await screen.findByText('This receipt was removed, so nothing was saved.')).toBeTruthy()
    expect(await savedExpenses()).toEqual([])
  })

  it('says why the form is empty when the receipt wasn’t scanned', async () => {
    // #when
    const amount = await openForm(false)

    // #then
    expect(amount.value).toBe('')
    expect(screen.getByText('This receipt wasn’t scanned. Fill in the details.')).toBeTruthy()
  })
})
