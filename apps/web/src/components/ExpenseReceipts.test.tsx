import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { softDeleteExpense, type ExpenseRow } from '@pancakemaker/ledger/queries'
import {
  changeReceipt,
  createReceipt,
  getExpenseReceipts,
  getReceipt,
  getUnlinkedReceipts,
} from '@pancakemaker/ledger/receipts'
import { saveNewExpense } from '@pancakemaker/ledger/save-expense'
import { ReceiptsProvider, useReceipts } from '../hooks/useReceipts.js'
import { UndoProvider } from '../hooks/useUndo.js'
import { setScanChoice } from '../lib/receipt-consent.js'
import { clearToken, storeToken } from '../sync/api-client.js'
import { useSync } from '../sync/SyncContext.js'
import { waitingReceipts } from '../sync/waiting-receipts.js'
import { getTestDb, renderWithProviders, setupTestDb } from '../test-utils.js'
import { ExpenseReceipts } from './ExpenseReceipts.js'
import { Modal } from './Modal.js'

vi.mock('../lib/open-pdf.js', () => ({
  loadWorker: async () => {},
  openPdf: async () => ({ pages: [], close: () => {} }),
}))

const ID = '11111111-1111-4111-8111-111111111111'
const CONFIG = {
  receipts: true,
  scanning: false,
  limits: { scansPerMonth: 100, storageBytes: 1024 ** 3, fileBytes: 5 * 1024 ** 2 },
  usage: { scansThisMonth: 0, storageBytes: 0 },
}
let expenseId: string
let config: unknown
let fileStatus: number
let uploadStatus: number
let scanAnswer: () => Response | Promise<Response>

beforeEach(async () => {
  localStorage.clear()
  await setupTestDb()
  storeToken('test-token')
  config = CONFIG
  fileStatus = 200
  uploadStatus = 200
  scanAnswer = () => new Response('{"status":"unreadable"}')
  URL.createObjectURL = vi.fn(() => 'blob:receipt')
  URL.revokeObjectURL = vi.fn()
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const { pathname } = new URL(String(input))
    if (pathname === '/receipts/config')
      return config ? new Response(JSON.stringify(config)) : new Response('{}', { status: 404 })
    if (pathname.endsWith('/scan')) return scanAnswer()
    if (pathname.endsWith('/file')) return new Response('file', { status: fileStatus })
    if (init?.method === 'PUT') return new Response('{"ok":true}', { status: uploadStatus })
    if (pathname === '/sync/pull')
      return new Response('{"entries":[],"has_more":false,"server_timestamp":"x"}')
    return new Response('{"ok":true}')
  })
  const { db, state } = getTestDb()
  const [panel] = await db.query<{ id: string }>(
    'SELECT id FROM panels WHERE route_id = ? AND is_default = 1',
    [state.businessRouteId],
  )
  const [category] = await db.query<{ id: string }>(
    'SELECT id FROM categories WHERE route_id = ?',
    [state.businessRouteId],
  )
  const expense = await saveNewExpense(db, state.userId, {
    panelId: panel.id,
    categoryId: category.id,
    amount: 1250,
    currency: 'USD',
    date: '2026-01-05',
  })
  expenseId = expense.id
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

function show(): void {
  renderWithProviders(
    <UndoProvider>
      <ReceiptsProvider>
        <ExpenseReceipts expenseKey={expenseId} amount={1250} currency="USD" />
      </ReceiptsProvider>
    </UndoProvider>,
  )
}

async function attachReceipt(): Promise<void> {
  const { db, state } = getTestDb()
  await createReceipt(db, state.userId, {
    id: ID,
    expenseKey: expenseId,
    contentType: 'image/jpeg',
    byteSize: 4,
  })
}

async function holdWaitingReceipt(): Promise<void> {
  await waitingReceipts.put({
    id: ID,
    userId: getTestDb().state.userId,
    expenseKey: expenseId,
    contentType: 'image/jpeg',
    bytes: new Uint8Array([0xff, 0xd8, 0xff]).buffer,
    createdAt: '2026-01-05T00:00:00.000Z',
  })
}

function choosePdf(input: HTMLElement): void {
  const pdf = new File(['%PDF-1.7'], 'bill.pdf', { type: 'application/pdf' })
  fireEvent.change(input, { target: { files: [pdf] } })
}

describe('receipts in the expense editor', () => {
  it('attaches a file', async () => {
    // #given
    show()
    const input = await screen.findByLabelText('Add receipt')

    // #when
    choosePdf(input)

    // #then
    await waitFor(async () =>
      expect(await getExpenseReceipts(getTestDb().db, expenseId)).toHaveLength(1),
    )
  })

  it('shows a file that is waiting to upload', async () => {
    // #given
    uploadStatus = 500
    show()

    // #when
    choosePdf(await screen.findByLabelText('Add receipt'))

    // #then
    expect(await screen.findByText('Waiting to upload')).toBeTruthy()
  })

  it('says and logs when a file can’t be saved', async () => {
    // #given
    const failure = new Error('This browser can’t resize photos')
    vi.spyOn(waitingReceipts, 'put').mockRejectedValue(failure)
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    show()

    // #when
    choosePdf(await screen.findByLabelText('Add receipt'))

    // #then
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toBe('Couldn’t save this file on your device. Try again.')
    expect(logged).toHaveBeenCalledWith('Couldn’t store the receipt', failure)
  })

  it('says when the receipt’s total differs from the expense', async () => {
    // #given
    const { db, state } = getTestDb()
    await attachReceipt()
    await changeReceipt(db, state.userId, ID, { total: 1350, currency: 'USD' })

    // #when
    show()

    // #then
    expect(await screen.findByText(/This receipt’s total is \$13\.50/)).toBeTruthy()
  })

  const folded = (element: HTMLElement): boolean => {
    const details = element.closest('details')
    return details !== null && !details.open
  }

  it('offers to add a receipt while there is none', async () => {
    // #when
    show()

    // #then
    expect(folded(await screen.findByLabelText('Add receipt'))).toBe(false)
  })

  it('tucks adding another away once there is a receipt', async () => {
    // #given
    await attachReceipt()

    // #when
    show()

    // #then
    await screen.findByRole('button', { name: 'Remove receipt' })
    expect(folded(screen.getByLabelText('Add receipt'))).toBe(true)
    expect(screen.getByText('+ Add another')).toBeTruthy()
  })

  it('says what a receipt is for', async () => {
    // #given
    const { db, state } = getTestDb()
    await attachReceipt()
    await changeReceipt(db, state.userId, ID, {
      vendor: 'Corner Cafe',
      total: 1250,
      currency: 'USD',
      receipt_date: '2026-01-05',
    })

    // #when
    show()

    // #then
    expect(await screen.findByText('Corner Cafe · $12.50 · 2026-01-05')).toBeTruthy()
  })

  it('removes a receipt and brings it back with Undo', async () => {
    // #given
    await attachReceipt()
    show()

    // #when
    fireEvent.click(await screen.findByRole('button', { name: 'Remove receipt' }))
    const undo = await screen.findByRole('button', { name: /undo/i })
    const afterRemoving = await getExpenseReceipts(getTestDb().db, expenseId)
    fireEvent.click(undo)

    // #then
    expect(afterRemoving).toEqual([])
    await waitFor(async () =>
      expect(await getExpenseReceipts(getTestDb().db, expenseId)).toHaveLength(1),
    )
  })

  it('offers Undo inside its dialog after the full size was closed', async () => {
    // #given
    await attachReceipt()
    renderWithProviders(
      <UndoProvider>
        <ReceiptsProvider>
          <Modal open title="Expense details" onClose={() => {}}>
            <ExpenseReceipts expenseKey={expenseId} amount={1250} currency="USD" />
          </Modal>
        </ReceiptsProvider>
      </UndoProvider>,
    )
    const hidden = true
    fireEvent.click(await screen.findByRole('button', { name: /full size/, hidden }))
    fireEvent.click(screen.getAllByRole('button', { name: 'Close', hidden }).at(-1)!)

    // #when
    fireEvent.click(screen.getByRole('button', { name: 'Remove receipt', hidden }))

    // #then
    const undo = await screen.findByRole('button', { name: /undo/i, hidden })
    expect(undo.closest('dialog')?.getAttribute('aria-label')).toBe('Expense details')
  })

  it('removes a waiting file and brings it back with Undo', async () => {
    // #given
    uploadStatus = 500
    await holdWaitingReceipt()
    show()

    // #when
    fireEvent.click(await screen.findByRole('button', { name: 'Remove receipt' }))
    const undo = await screen.findByRole('button', { name: /undo/i })
    await waitFor(() => expect(screen.queryByText('Waiting to upload')).toBeNull())
    fireEvent.click(undo)

    // #then
    expect(await screen.findByText('Waiting to upload')).toBeTruthy()
  })

  it('shows a receipt once while its uploaded file is still on the device', async () => {
    // #given
    uploadStatus = 500
    await attachReceipt()
    await holdWaitingReceipt()

    // #when
    show()
    await screen.findByRole('button', { name: 'Remove receipt' })
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)))

    // #then
    expect(screen.getAllByRole('button', { name: 'Remove receipt' })).toHaveLength(1)
  })

  it('explains a file that is not on this account', async () => {
    // #given
    fileStatus = 404
    await attachReceipt()

    // #when
    show()

    // #then
    expect(await screen.findByText('File not on this account')).toBeTruthy()
  })

  it('points to sign-in when the device is not signed in', async () => {
    // #given
    clearToken()

    // #when
    show()

    // #then
    const link = await screen.findByRole('link', { name: 'Sign in to add receipts' })
    expect(link.getAttribute('href')).toBe('/auth/login')
  })

  it('asks a signed-out device to sign in to see a receipt', async () => {
    // #given
    clearToken()
    await attachReceipt()

    // #when
    show()

    // #then
    expect(await screen.findByText('Sign in to see this receipt')).toBeTruthy()
  })

  it('shows nothing when the server has no receipts', async () => {
    // #given
    config = null

    // #when
    show()
    await waitFor(() => expect(fetch).toHaveBeenCalled())

    // #then
    expect(screen.queryByText('Receipts')).toBeNull()
  })

  it('shows why a background upload was refused, without a reload', async () => {
    // #given
    let answer: ((response: Response) => void) | undefined
    const answerOthers = vi.mocked(globalThis.fetch).getMockImplementation()!
    vi.mocked(globalThis.fetch).mockImplementation((input, init) =>
      init?.method === 'PUT'
        ? new Promise((resolve) => (answer = resolve))
        : answerOthers(input, init),
    )
    await holdWaitingReceipt()
    show()
    await screen.findByText('Waiting to upload')
    await waitFor(() => expect(answer).toBeDefined())

    // #when
    answer!(
      new Response(JSON.stringify({ error: 'Receipt storage is full', code: 'storage_full' }), {
        status: 413,
      }),
    )

    // #then
    expect(await screen.findByText('Receipt storage is full')).toBeTruthy()
  })

  it('keeps Undo working when Remove is activated twice', async () => {
    // #given
    uploadStatus = 500
    await holdWaitingReceipt()
    show()
    const remove = await screen.findByRole('button', { name: 'Remove receipt' })

    // #when
    fireEvent.click(remove)
    fireEvent.click(remove)
    await waitFor(() => expect(screen.queryByText('Waiting to upload')).toBeNull())
    fireEvent.click(await screen.findByRole('button', { name: /undo/i }))

    // #then
    expect(await screen.findByText('Waiting to upload')).toBeTruthy()
  })

  it.each([
    ['while the first removal runs', false],
    ['after the first removal finished', true],
  ])('keeps the Undo entry when a removal repeats %s', async (_, sequential) => {
    // #given
    uploadStatus = 500
    await holdWaitingReceipt()
    function RemoveTwice(): ReactNode {
      const receipts = useReceipts()
      async function removeTwice(): Promise<void> {
        const first = receipts!.removeReceipt(ID)
        if (sequential) await first
        await Promise.all([first, receipts!.removeReceipt(ID)])
      }
      return receipts && <button onClick={() => void removeTwice()}>remove twice</button>
    }
    renderWithProviders(
      <UndoProvider>
        <ReceiptsProvider>
          <RemoveTwice />
        </ReceiptsProvider>
      </UndoProvider>,
    )

    // #when
    fireEvent.click(await screen.findByRole('button', { name: 'remove twice' }))
    const undo = await screen.findByRole('button', { name: /undo/i })
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)))
    fireEvent.click(undo.isConnected ? undo : screen.getByRole('button', { name: /undo/i }))

    // #then
    await waitFor(async () => expect(await waitingReceipts.get(ID)).toBeDefined())
  })

  async function configLoaded(): Promise<void> {
    const key = `pancakemaker_receipts_config:${getTestDb().state.userId}`
    await waitFor(() => expect(localStorage.getItem(key)).not.toBeNull())
  }

  async function holdTrayReceipt(): Promise<void> {
    const { db, state } = getTestDb()
    await createReceipt(db, state.userId, {
      id: ID,
      expenseKey: null,
      contentType: 'image/jpeg',
      byteSize: 4,
    })
  }

  async function addAnotherExpense(): Promise<ExpenseRow> {
    const { db, state } = getTestDb()
    const [expense] = await db.query<ExpenseRow>('SELECT * FROM expenses')
    return saveNewExpense(db, state.userId, {
      panelId: expense.panel_id,
      categoryId: expense.category_id,
      amount: 700,
      currency: 'USD',
      date: '2026-01-06',
    })
  }

  async function openTray(): Promise<HTMLElement> {
    fireEvent.click(await screen.findByText('Use one from Receipts to review'))
    return screen.findByRole('button', { name: /^Attach/ })
  }

  it('attaches a receipt from the tray', async () => {
    // #given
    await holdTrayReceipt()
    show()

    // #when
    fireEvent.click(await openTray())

    // #then
    await waitFor(async () =>
      expect(await getExpenseReceipts(getTestDb().db, expenseId)).toHaveLength(1),
    )
  })

  it('takes a tray receipt back off the expense with Undo', async () => {
    // #given
    await holdTrayReceipt()
    show()

    // #when
    fireEvent.click(await openTray())
    fireEvent.click(await screen.findByRole('button', { name: /undo/i }))

    // #then
    await waitFor(async () => expect(await getUnlinkedReceipts(getTestDb().db)).toHaveLength(1))
  })

  describe('from an expense that is gone', () => {
    const GONE = 'expense-deleted-elsewhere'

    beforeEach(async () => {
      const { db, state } = getTestDb()
      await holdTrayReceipt()
      await changeReceipt(db, state.userId, ID, { expense_key: GONE })
      show()
    })

    it('attaches the receipt', async () => {
      // #when
      fireEvent.click(await openTray())

      // #then
      await waitFor(async () =>
        expect(await getExpenseReceipts(getTestDb().db, expenseId)).toHaveLength(1),
      )
    })

    it('puts the receipt back as it was with Undo', async () => {
      // #when
      fireEvent.click(await openTray())
      fireEvent.click(await screen.findByRole('button', { name: /undo/i }))

      // #then
      await waitFor(async () =>
        expect((await getReceipt(getTestDb().db, ID))!.expense_key).toBe(GONE),
      )
    })
  })

  it('lists a receipt as soon as its expense is gone', async () => {
    // #given
    const { db, state } = getTestDb()
    const other = await addAnotherExpense()
    await holdTrayReceipt()
    await changeReceipt(db, state.userId, ID, { expense_key: other.id })
    function ExpensesArrive(): ReactNode {
      const { notifyLocalChange } = useSync()
      return <button onClick={() => notifyLocalChange(['expenses'])}>sync</button>
    }
    renderWithProviders(
      <ReceiptsProvider>
        <ExpensesArrive />
        <ExpenseReceipts expenseKey={expenseId} amount={1250} currency="USD" />
      </ReceiptsProvider>,
    )
    await screen.findByLabelText('Add receipt')
    const before = screen.queryByText('Use one from Receipts to review')

    // #when
    await softDeleteExpense(db, other.id)
    fireEvent.click(screen.getByRole('button', { name: 'sync' }))

    // #then
    expect(before).toBeNull()
    expect(await screen.findByText('Use one from Receipts to review')).toBeTruthy()
  })

  it('doesn’t take a tray receipt that was attached elsewhere meanwhile', async () => {
    // #given
    const { db, state } = getTestDb()
    await holdTrayReceipt()
    const other = await addAnotherExpense()
    show()
    const attach = await openTray()
    await changeReceipt(db, state.userId, ID, { expense_key: other.id })

    // #when
    fireEvent.click(attach)

    // #then
    expect((await screen.findByRole('alert')).textContent).toMatch(/already attached/)
    expect((await getReceipt(db, ID))!.expense_key).toBe(other.id)
  })

  it('doesn’t attach a tray receipt that was removed meanwhile', async () => {
    // #given
    const { db, state } = getTestDb()
    await holdTrayReceipt()
    show()
    const attach = await openTray()
    await changeReceipt(db, state.userId, ID, { deleted_at: '2026-01-06T00:00:00.000Z' })

    // #when
    fireEvent.click(attach)

    // #then
    expect((await screen.findByRole('alert')).textContent).toMatch(/was removed/)
    expect((await getReceipt(db, ID))!.expense_key).toBeNull()
  })

  it('attaches once when Attach is tapped twice', async () => {
    // #given
    await holdTrayReceipt()
    show()
    const attach = await openTray()

    // #when
    fireEvent.click(attach)
    fireEvent.click(attach)
    await screen.findByRole('button', { name: /undo/i })
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)))

    // #then
    const updates = await getTestDb().db.query(
      "SELECT * FROM sync_log WHERE table_name = 'receipts' AND action = 'update'",
    )
    expect(updates).toHaveLength(1)
  })

  it('says why an attached receipt wasn’t scanned', async () => {
    // #given
    config = { ...CONFIG, scanning: true }
    setScanChoice(getTestDb().state.userId, 'on')
    scanAnswer = () =>
      new Response(JSON.stringify({ error: 'No scans left this month', code: 'scan_limit' }), {
        status: 429,
      })
    show()
    await configLoaded()

    // #when
    choosePdf(await screen.findByLabelText('Add receipt'))

    // #then
    expect((await screen.findByRole('alert')).textContent).toBe('No scans left this month')
  })

  it.each([null, 'off'] as const)(
    'sends nothing to be scanned when the choice is %s',
    async (choice) => {
      // #given
      config = { ...CONFIG, scanning: true }
      if (choice) setScanChoice(getTestDb().state.userId, choice)
      show()
      await configLoaded()

      // #when
      choosePdf(await screen.findByLabelText('Add receipt'))
      await screen.findByRole('button', { name: 'Remove receipt' })
      await act(() => new Promise((resolve) => setTimeout(resolve, 50)))

      // #then
      const paths = vi.mocked(fetch).mock.calls.map(([input]) => String(input))
      expect(paths.filter((path) => path.endsWith('/scan'))).toEqual([])
    },
  )

  const scanned = (total: string): Response =>
    new Response(
      JSON.stringify({
        status: 'done',
        scan: {
          vendor: 'Corner Cafe',
          date: '2026-01-05',
          total,
          currency: 'USD',
          sales_tax: null,
          description: null,
          category: null,
          unclear: [],
        },
      }),
    )
  const noScans = (): Response =>
    new Response(JSON.stringify({ error: 'No scans left this month', code: 'scan_limit' }), {
      status: 429,
    })
  const scanRequests = (): number =>
    vi.mocked(fetch).mock.calls.filter(([input]) => String(input).endsWith('/scan')).length
  const settle = (): Promise<void> => act(() => new Promise((resolve) => setTimeout(resolve, 100)))

  function allowScans(choice: 'on' | 'off' = 'on'): void {
    config = { ...CONFIG, scanning: true }
    setScanChoice(getTestDb().state.userId, choice)
  }

  it('reports a different total after attaching an unscanned tray receipt', async () => {
    // #given
    allowScans()
    scanAnswer = () => scanned('13.50')
    await holdTrayReceipt()
    show()
    await configLoaded()

    // #when
    fireEvent.click(await openTray())

    // #then
    expect(await screen.findByText(/This receipt’s total is \$13\.50/)).toBeTruthy()
  })

  it('attaches and offers Undo while the scan is still running', async () => {
    // #given
    allowScans()
    let release = (): void => {}
    const held = new Promise<Response>((resolve) => (release = () => resolve(noScans())))
    scanAnswer = () => held
    await holdTrayReceipt()
    show()
    await configLoaded()

    // #when
    fireEvent.click(await openTray())
    fireEvent.click(await screen.findByRole('button', { name: /undo/i }))

    // #then
    await waitFor(() => expect(scanRequests()).toBe(1))
    await waitFor(async () => expect(await getUnlinkedReceipts(getTestDb().db)).toHaveLength(1))
    // A scan left running would be joined by later tests with the same id.
    release()
    await settle()
  })

  it('keeps a tray receipt attached when its scan fails', async () => {
    // #given
    allowScans()
    scanAnswer = noScans
    await holdTrayReceipt()
    show()
    await configLoaded()

    // #when
    fireEvent.click(await openTray())

    // #then
    expect((await screen.findByRole('alert')).textContent).toBe('No scans left this month')
    expect(await getExpenseReceipts(getTestDb().db, expenseId)).toHaveLength(1)
    expect(screen.getByRole('button', { name: /undo/i })).toBeTruthy()
  })

  it('scans an unscanned receipt only when asked', async () => {
    // #given
    allowScans()
    scanAnswer = () => scanned('13.50')
    await attachReceipt()
    show()
    await configLoaded()
    const button = await screen.findByRole('button', { name: 'Scan' })
    expect(screen.getByText('Not scanned')).toBeTruthy()
    await settle()
    const before = scanRequests()

    // #when
    fireEvent.click(button)

    // #then
    expect(await screen.findByText(/This receipt’s total is \$13\.50/)).toBeTruthy()
    expect([before, scanRequests()]).toEqual([0, 1])
    await waitFor(() => expect(screen.queryByText('Not scanned')).toBeNull())
  })

  it('offers no Scan button with scanning turned off', async () => {
    // #given
    allowScans('off')
    await attachReceipt()

    // #when
    show()
    await configLoaded()

    // #then
    expect(await screen.findByText('Not scanned')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Scan' })).toBeNull()
  })

  it('scans once when Scan is tapped twice, and says why it failed', async () => {
    // #given
    allowScans()
    scanAnswer = noScans
    await attachReceipt()
    show()
    await configLoaded()
    const button = await screen.findByRole('button', { name: 'Scan' })

    // #when
    fireEvent.click(button)
    fireEvent.click(button)
    const busy = screen.getByRole<HTMLButtonElement>('button', { name: 'Scanning…' }).disabled

    // #then
    expect((await screen.findByRole('alert')).textContent).toBe('No scans left this month')
    await settle()
    expect([busy, scanRequests()]).toEqual([true, 1])
  })

  it('says when each tray receipt was added', async () => {
    // #given
    await holdTrayReceipt()
    await getTestDb().db.execute('UPDATE receipts SET created_at = ?', ['2026-01-05T12:04:00.000Z'])

    // #when
    show()

    // #then
    expect((await openTray()).textContent).toMatch(/added Jan \d, \d{1,2}:\d{2}\s[AP]M/)
  })

  const file = (name: string, type: string): File => new File(['%PDF-1.7'], name, { type })

  async function storedAtFirstScan(...files: File[]): Promise<number> {
    allowScans()
    let stored: number | undefined
    scanAnswer = async () => {
      stored ??= (await getExpenseReceipts(getTestDb().db, expenseId)).length
      return scanned('12.50')
    }
    show()
    await configLoaded()
    fireEvent.change(await screen.findByLabelText('Add receipt'), { target: { files } })
    await waitFor(() => expect(stored).toBeDefined())
    await settle()
    return stored!
  }

  it('stores every file before reading the first', async () => {
    // #when
    const stored = await storedAtFirstScan(
      file('one.pdf', 'application/pdf'),
      file('two.pdf', 'application/pdf'),
      file('three.pdf', 'application/pdf'),
    )

    // #then
    expect([stored, scanRequests()]).toEqual([3, 3])
  })

  it('stores and reads the other files when one can’t be stored', async () => {
    // #when
    const stored = await storedAtFirstScan(
      file('one.pdf', 'application/pdf'),
      file('IMG_1.HEIC', 'image/heic'),
      file('three.pdf', 'application/pdf'),
    )

    // #then
    expect([stored, scanRequests()]).toEqual([2, 2])
    expect(screen.getByRole('alert').textContent).toMatch(/Save this photo as a JPEG/)
  })

  it('doesn’t try to scan a tray receipt attached while signed out', async () => {
    // #given
    allowScans()
    localStorage.setItem(
      `pancakemaker_receipts_config:${getTestDb().state.userId}`,
      JSON.stringify(config),
    )
    clearToken()
    const logged = vi.spyOn(console, 'error')
    await holdTrayReceipt()
    show()

    // #when
    fireEvent.click(await openTray())
    await screen.findByRole('button', { name: /undo/i })
    await settle()

    // #then
    expect(screen.queryByRole('alert')).toBeNull()
    expect([scanRequests(), logged.mock.calls.length]).toEqual([0, 0])
  })
})
