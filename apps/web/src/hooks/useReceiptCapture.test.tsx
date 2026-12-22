import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AddReceiptButton } from '../components/AddReceiptButton.js'
import {
  changeReceipt,
  createReceipt,
  getExpenseReceipts,
  getUnlinkedReceipts,
  type NewReceipt,
} from '../db/receipts.js'
import type { ExpenseRow } from '../db/queries.js'
import { getScanChoice, setScanChoice } from '../lib/receipt-consent.js'
import { clearToken, storeToken } from '../sync/api-client.js'
import { uploadWaitingReceipts } from '../sync/receipt-upload.js'
import { waitingReceipts } from '../sync/waiting-receipts.js'
import { getTestDb, renderWithProviders, setupTestDb } from '../test-utils.js'
import { Receipts } from '../views/Receipts.js'
import { ReceiptCaptureProvider } from './useReceiptCapture.js'
import { ReceiptsProvider } from './useReceipts.js'
import { UndoProvider } from './useUndo.js'

const CONFIG = {
  receipts: true,
  scanning: true,
  limits: { scansPerMonth: 100, storageBytes: 1024 ** 3, fileBytes: 5 * 1024 ** 2 },
  usage: { scansThisMonth: 12, storageBytes: 0 },
}
const SCAN = {
  vendor: 'Corner Cafe',
  date: '2026-01-05',
  total: '12.50',
  currency: 'USD',
  sales_tax: null,
  description: null,
  category: null,
  unclear: [],
}
const pdf = (name: string): File => new File(['%PDF-1.7'], name, { type: 'application/pdf' })
let config: unknown
let upload: () => Response
let scans: number
let scanAnswer: () => Response
const ID_A = '11111111-1111-4111-8111-111111111111'
const ID_B = '22222222-2222-4222-8222-222222222222'
const newReceipt = (id: string): NewReceipt => ({
  id,
  expenseKey: null,
  contentType: 'image/jpeg',
  byteSize: 4,
})

beforeEach(async () => {
  localStorage.clear()
  const { state } = await setupTestDb()
  for (const r of await waitingReceipts.list(state.userId)) await waitingReceipts.remove(r.id)
  storeToken('test-token')
  config = CONFIG
  scans = 0
  scanAnswer = () => new Response(JSON.stringify({ status: 'done', scan: SCAN }))
  upload = () => new Response('{"ok":true}')
  URL.createObjectURL = vi.fn(() => 'blob:receipt')
  URL.revokeObjectURL = vi.fn()
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const { pathname } = new URL(String(input))
    if (pathname === '/receipts/config')
      return config ? new Response(JSON.stringify(config)) : new Response('{}', { status: 404 })
    if (init?.method === 'PUT') return upload()
    if (pathname.endsWith('/scan')) {
      scans++
      return scanAnswer()
    }
    if (pathname.endsWith('/file')) return new Response('file')
    if (pathname === '/sync/pull')
      return new Response('{"entries":[],"has_more":false,"server_timestamp":"x"}')
    return new Response('{"ok":true}')
  })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

function show(route = '/'): void {
  renderWithProviders(
    <UndoProvider>
      <ReceiptsProvider>
        <ReceiptCaptureProvider>
          <AddReceiptButton />
          <Routes>
            <Route path="/" element={null} />
            <Route path="/receipts" element={<Receipts />} />
          </Routes>
        </ReceiptCaptureProvider>
      </ReceiptsProvider>
    </UndoProvider>,
    route,
  )
}

async function choose(...files: File[]): Promise<void> {
  await screen.findByRole('button', { name: 'Add receipt' })
  fireEvent.change(screen.getByLabelText('Choose receipts'), { target: { files } })
}

const press = (name: string | RegExp): boolean =>
  fireEvent.click(screen.getByRole('button', { name, hidden: true }))
const amount = () => screen.findByLabelText<HTMLInputElement>(/^Amount/)

describe('Add receipt', () => {
  it('asks before the first scan, then reads the receipt', async () => {
    // #given
    show()
    await choose(pdf('bill.pdf'))
    expect(await screen.findByText(/sent to Anthropic/)).toBeTruthy()
    const scansBeforeAnswer = scans

    // #when
    press('Read my receipts')

    // #then
    expect((await amount()).value).toBe('12.50')
    expect([scansBeforeAnswer, scans]).toEqual([0, 1])
    expect(getScanChoice(getTestDb().state.userId)).toBe('on')
  })

  it('attaches without scanning when the user says no', async () => {
    // #given
    show()
    await choose(pdf('bill.pdf'))
    await screen.findByText(/sent to Anthropic/)

    // #when
    press('Just attach them')

    // #then
    expect((await amount()).value).toBe('')
    expect(scans).toBe(0)
  })

  it('sends several files to the tray', async () => {
    // #given
    setScanChoice(getTestDb().state.userId, 'on')
    show()

    // #when
    await choose(pdf('one.pdf'), pdf('two.pdf'))

    // #then
    await waitFor(() => expect(scans).toBe(2))
    await waitFor(() => expect(screen.getAllByText(/Corner Cafe/)).toHaveLength(2))
    expect(await getUnlinkedReceipts(getTestDb().db)).toHaveLength(2)
  })

  it('keeps a receipt in the tray when the form is closed', async () => {
    // #given
    setScanChoice(getTestDb().state.userId, 'on')
    show()
    await choose(pdf('bill.pdf'))
    await amount()

    // #when
    press('Cancel')

    // #then
    await waitFor(() => expect(screen.queryByLabelText(/^Amount/)).toBeNull())
    expect(await getUnlinkedReceipts(getTestDb().db)).toHaveLength(1)
  })

  it('takes the expense offline and attaches the receipt when it uploads', async () => {
    // #given
    const { db, state } = getTestDb()
    setScanChoice(state.userId, 'on')
    upload = () => {
      throw new TypeError('offline')
    }
    show()
    await choose(pdf('bill.pdf'))
    fireEvent.change(await amount(), { target: { value: '8.00' } })
    expect(screen.getByText(/Waiting to upload/)).toBeTruthy()
    fireEvent.click(screen.getByLabelText('Category'))
    fireEvent.click(screen.getAllByRole('option', { hidden: true })[0])
    press('Add')
    await waitFor(() => expect(screen.queryByLabelText(/^Amount/)).toBeNull())
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)))

    // #when
    upload = () => new Response('{"ok":true}')
    await uploadWaitingReceipts(db, state.userId)

    // #then
    const [expense] = await db.query<ExpenseRow>('SELECT * FROM expenses')
    expect(await getExpenseReceipts(db, expense.id)).toHaveLength(1)
  })

  it('explains a photo the browser can’t open', async () => {
    // #given
    setScanChoice(getTestDb().state.userId, 'off')
    show()

    // #when
    await choose(new File(['x'], 'IMG_1.HEIC', { type: 'image/heic' }))

    // #then
    expect(await screen.findByText(/Save this photo as a JPEG and try again/)).toBeTruthy()
  })

  it('says how much storage is used when it’s full', async () => {
    // #given
    setScanChoice(getTestDb().state.userId, 'off')
    const error = 'Receipt storage is full. 1,024 MB of 1,024 MB is used'
    upload = () => new Response(JSON.stringify({ error, code: 'storage_full' }), { status: 413 })
    show()

    // #when
    await choose(pdf('bill.pdf'))

    // #then
    expect(await screen.findByText(error)).toBeTruthy()
  })

  it('explains sign-in instead of opening the file picker', async () => {
    // #given
    clearToken()
    show()

    // #when
    fireEvent.click(await screen.findByRole('button', { name: 'Add receipt' }))

    // #then
    expect(await screen.findByText(/Receipts need cloud sync/)).toBeTruthy()
    expect(screen.getByText('Sign in').getAttribute('href')).toBe('/auth/login')
  })

  it('is hidden when the server has no receipts', async () => {
    // #given
    config = null

    // #when
    show()
    await waitFor(() => expect(fetch).toHaveBeenCalled())

    // #then
    expect(screen.queryByRole('button', { name: 'Add receipt' })).toBeNull()
  })

  it('drops the chosen files and sends nothing when the question is dismissed', async () => {
    // #given
    show()
    await choose(pdf('bill.pdf'))
    await screen.findByText(/sent to Anthropic/)

    // #when
    press('Close')

    // #then
    await waitFor(() => expect(screen.queryByText(/sent to Anthropic/)).toBeNull())
    expect(await waitingReceipts.list(getTestDb().state.userId)).toEqual([])
    expect(scans).toBe(0)
    expect(getScanChoice(getTestDb().state.userId)).toBeNull()
  })

  it('doesn’t scan a tray receipt before the user has chosen', async () => {
    // #given
    const { db, state } = getTestDb()
    await createReceipt(db, state.userId, newReceipt(ID_A))
    show('/receipts')

    // #when
    fireEvent.click(await screen.findByRole('button', { name: 'Review' }))
    await amount()

    // #then
    expect(screen.getByText(/wasn’t scanned/)).toBeTruthy()
    expect(scans).toBe(0)
  })

  it('says why several receipts weren’t scanned and keeps them reviewable', async () => {
    // #given
    setScanChoice(getTestDb().state.userId, 'on')
    scanAnswer = () =>
      new Response(JSON.stringify({ error: 'No scans left this month', code: 'scan_limit' }), {
        status: 429,
      })
    show()

    // #when
    await choose(pdf('one.pdf'), pdf('two.pdf'))

    // #then
    expect(await screen.findByText('No scans left this month')).toBeTruthy()
    await waitFor(() =>
      expect(screen.getAllByText('Not scanned', { selector: 'p' })).toHaveLength(2),
    )
    expect(screen.getAllByRole('button', { name: 'Review', hidden: true })).toHaveLength(2)
  })

  it('leaves a newer receipt open when an older form finishes late', async () => {
    // #given
    const { db, state } = getTestDb()
    await createReceipt(db, state.userId, newReceipt(ID_A))
    await createReceipt(db, state.userId, newReceipt(ID_B))
    await changeReceipt(db, state.userId, ID_A, { vendor: 'Alpha Deli' })
    await changeReceipt(db, state.userId, ID_B, { vendor: 'Bravo Books' })
    setScanChoice(state.userId, 'off')
    show('/receipts')
    const review = async (vendor: string): Promise<void> => {
      const item = (await screen.findByText(vendor)).closest('li')!
      fireEvent.click(within(item).getByRole('button', { name: 'Review', hidden: true }))
    }
    await review('Alpha Deli')
    fireEvent.change(await amount(), { target: { value: '4.00' } })
    fireEvent.click(screen.getByLabelText('Category'))
    fireEvent.click(screen.getAllByRole('option', { hidden: true })[0])
    let release = (): void => {}
    const held = new Promise<undefined>((resolve) => (release = () => resolve(undefined)))
    vi.spyOn(waitingReceipts, 'get').mockImplementationOnce(() => held)
    press('Add')
    press('Cancel')
    await review('Bravo Books')
    await screen.findByAltText('Receipt from Bravo Books')

    // #when
    await act(async () => {
      release()
      await new Promise((resolve) => setTimeout(resolve, 50))
    })

    // #then
    expect(await db.query('SELECT id FROM expenses')).toHaveLength(1)
    expect(screen.getByAltText('Receipt from Bravo Books')).toBeTruthy()
  })
})
