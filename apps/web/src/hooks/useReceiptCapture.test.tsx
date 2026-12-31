import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { useState, type ReactNode } from 'react'
import { Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AddReceiptButton } from '../components/AddReceiptButton.js'
import { CaptureBar } from '../components/CaptureBar.js'
import { QuickAdd } from '../components/QuickAdd.js'
import { ExpenseReceipts } from '../components/ExpenseReceipts.js'
import { ReceiptSettingsCard } from '../components/ReceiptSettingsCard.js'
import {
  changeReceipt,
  createReceipt,
  getExpenseReceipts,
  getUnlinkedReceipts,
  type NewReceipt,
} from '@pancakemaker/ledger/receipts'
import type { ExpenseRow } from '@pancakemaker/ledger/queries'
import { saveNewExpense } from '@pancakemaker/ledger/save-expense'
import { getScanChoice, setScanChoice } from '../lib/receipt-consent.js'
import { clearToken, clearUserEmail, storeToken, storeUserEmail } from '../sync/api-client.js'
import { uploadWaitingReceipts } from '../sync/receipt-upload.js'
import { waitingReceipts } from '../sync/waiting-receipts.js'
import { getTestDb, renderWithProviders, setupTestDb } from '../test-utils.js'
import { Receipts } from '../views/Receipts.js'
import { ReceiptCaptureProvider } from './useReceiptCapture.js'
import { ReceiptsProvider, useReceipts, type StoredFile } from './useReceipts.js'
import { UndoProvider } from './useUndo.js'

vi.mock('../lib/open-pdf.js', () => ({
  loadWorker: async () => {},
  openPdf: async () => ({ pages: [], close: () => {} }),
}))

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
let scanAnswer: () => Response | Promise<Response>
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

function show(route = '/', extra: ReactNode = null): void {
  renderWithProviders(
    <UndoProvider>
      <ReceiptsProvider>
        <ReceiptCaptureProvider>
          <AddReceiptButton />
          {extra}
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
  await screen.findAllByRole('button', { name: 'Add receipt' })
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
    expect(await screen.findByText('one.pdf: No scans left this month')).toBeTruthy()
    expect(screen.getByText('two.pdf: No scans left this month')).toBeTruthy()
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

function Form({ onClose }: { onClose: () => void }): ReactNode {
  const [open, setOpen] = useState(true)
  return (
    <QuickAdd
      open={open}
      onClose={() => {
        setOpen(false)
        onClose()
      }}
      categories={[]}
      onAdd={async () => {}}
    />
  )
}

const inForm = (): HTMLElement =>
  within(document.querySelector<HTMLElement>('dialog[aria-label="Add Expense"]')!).getByRole(
    'button',
    { name: 'Add receipt', hidden: true },
  )

const pick = (...files: File[]): boolean =>
  fireEvent.change(screen.getByLabelText('Choose receipts'), { target: { files } })

const heading = (): HTMLElement => screen.getByRole('heading', { name: 'Receipts to review' })

async function storeTrayReceipt(id: string): Promise<void> {
  const { db, state } = getTestDb()
  await createReceipt(db, state.userId, newReceipt(id))
}

describe('the scanning switch', () => {
  const toggle = () => screen.findByRole('switch', { name: 'Read receipts automatically' })

  it('shows on once the question is answered while Settings is open', async () => {
    // #given
    show('/', <ReceiptSettingsCard />)
    expect((await toggle()).getAttribute('aria-checked')).toBe('false')
    await choose(pdf('bill.pdf'))
    await screen.findByText(/sent to Anthropic/)

    // #when
    press('Read my receipts')

    // #then
    expect((await toggle()).getAttribute('aria-checked')).toBe('true')
  })

  it('follows a choice made in another tab', async () => {
    // #given
    show('/', <ReceiptSettingsCard />)
    await toggle()

    // #when
    act(() => {
      localStorage.setItem(`pancakemaker_receipt_scanning:${getTestDb().state.userId}`, 'on')
      window.dispatchEvent(new StorageEvent('storage'))
    })

    // #then
    expect((await toggle()).getAttribute('aria-checked')).toBe('true')
  })
})

describe('a batch', () => {
  it('stores every file before reading the first', async () => {
    // #given
    setScanChoice(getTestDb().state.userId, 'on')
    let storedAtFirstScan: number | undefined
    let release = (): void => {}
    const held = new Promise<void>((resolve) => (release = resolve))
    scanAnswer = async () => {
      storedAtFirstScan ??= (await getUnlinkedReceipts(getTestDb().db)).length
      await held
      return new Response(JSON.stringify({ status: 'done', scan: SCAN }))
    }
    show()

    // #when
    await choose(pdf('one.pdf'), pdf('two.pdf'), pdf('three.pdf'))

    // #then
    expect(await screen.findByText('Reading receipt 1 of 3…')).toBeTruthy()
    await waitFor(() => expect(storedAtFirstScan).toBe(3))
    release()
    await waitFor(() => expect(scans).toBe(3))
  })

  it('stops reading when scanning is turned off partway', async () => {
    // #given
    const { db, state } = getTestDb()
    setScanChoice(state.userId, 'on')
    scanAnswer = () => {
      setScanChoice(state.userId, 'off')
      return new Response(JSON.stringify({ status: 'done', scan: SCAN }))
    }
    show()

    // #when
    await choose(pdf('one.pdf'), pdf('two.pdf'), pdf('three.pdf'))
    await screen.findByText(/Corner Cafe/)
    await act(() => new Promise((resolve) => setTimeout(resolve, 100)))

    // #then
    expect(scans).toBe(1)
    expect(await getUnlinkedReceipts(db)).toHaveLength(3)
  })
})

describe('adding a receipt from a form', () => {
  beforeEach(() => setScanChoice(getTestDb().state.userId, 'off'))

  it('keeps the form and its values when the picker is canceled', async () => {
    // #given
    const onClose = vi.fn()
    const opened = vi.spyOn(HTMLInputElement.prototype, 'click')
    show('/', <Form onClose={onClose} />)
    await screen.findAllByRole('button', { name: 'Add receipt', hidden: true })
    fireEvent.change(await amount(), { target: { value: '9.50' } })

    // #when
    fireEvent.click(inForm())

    // #then
    expect(opened).toHaveBeenCalledOnce()
    expect(onClose).not.toHaveBeenCalled()
    expect((await amount()).value).toBe('9.50')
  })

  it('closes the form once a file is chosen', async () => {
    // #given
    const onClose = vi.fn()
    show('/', <Form onClose={onClose} />)
    await screen.findAllByRole('button', { name: 'Add receipt', hidden: true })
    fireEvent.click(inForm())

    // #when
    pick(pdf('bill.pdf'))

    // #then
    expect(onClose).toHaveBeenCalledOnce()
    await amount()
  })

  it('doesn’t close the form for a file chosen elsewhere after a canceled pick', async () => {
    // #given
    const onClose = vi.fn()
    show('/', <Form onClose={onClose} />)
    await screen.findAllByRole('button', { name: 'Add receipt', hidden: true })
    fireEvent.click(inForm())

    // #when
    fireEvent.click(screen.getAllByRole('button', { name: 'Add receipt', hidden: true })[0])
    pick(pdf('bill.pdf'))

    // #then
    expect(onClose).not.toHaveBeenCalled()
  })

  it('keeps the form behind the sign-in message', async () => {
    // #given
    clearToken()
    const onClose = vi.fn()
    show('/', <Form onClose={onClose} />)
    await screen.findAllByRole('button', { name: 'Add receipt', hidden: true })

    // #when
    fireEvent.click(inForm())

    // #then
    expect(await screen.findByText(/Receipts need cloud sync/)).toBeTruthy()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('closes the capture bar only once a file is chosen', async () => {
    // #given
    const onClose = vi.fn()
    show('/', <CaptureBar open routeLabel="Personal" onSubmit={() => {}} onClose={onClose} />)
    const bar = (await screen.findByLabelText('Close capture')).parentElement!

    // #when
    fireEvent.click(await within(bar).findByRole('button', { name: 'Add receipt' }))
    const closedOnTap = onClose.mock.calls.length
    pick(pdf('bill.pdf'))

    // #then
    expect([closedOnTap, onClose.mock.calls.length]).toEqual([0, 1])
  })
})

describe('focus after a receipt dialog', () => {
  it('moves to the page heading when the notice closes and its opener is gone', async () => {
    // #given
    setScanChoice(getTestDb().state.userId, 'off')
    show('/receipts')
    await choose(new File(['x'], 'IMG_1.HEIC', { type: 'image/heic' }))
    await screen.findByText(/Save this photo as a JPEG/)

    // #when
    press('Close')

    // #then
    await waitFor(() => expect(document.activeElement).toBe(heading()))
  })

  it('moves to the page heading when the question is closed', async () => {
    // #given
    show('/receipts')
    await choose(pdf('bill.pdf'))
    await screen.findByText(/sent to Anthropic/)

    // #when
    press('Close')

    // #then
    await waitFor(() => expect(document.activeElement).toBe(heading()))
  })

  it('moves to the page heading when the focused row is removed', async () => {
    // #given
    await storeTrayReceipt(ID_A)
    show('/receipts')
    const remove = await screen.findByRole('button', { name: 'Remove' })
    remove.focus()

    // #when
    fireEvent.click(remove)

    // #then
    await waitFor(() => expect(document.activeElement).toBe(heading()))
  })
})

describe('telling receipts apart', () => {
  it('shows when each one in the tray was added, uploaded or not', async () => {
    // #given
    const { db, state } = getTestDb()
    await storeTrayReceipt(ID_A)
    await db.execute('UPDATE receipts SET created_at = ?', ['2026-01-05T12:04:00.000Z'])
    upload = () => new Response('{}', { status: 500 })
    await waitingReceipts.put({
      id: ID_B,
      userId: state.userId,
      expenseKey: null,
      contentType: 'image/jpeg',
      bytes: new Uint8Array([0xff, 0xd8, 0xff]).buffer,
      createdAt: '2026-02-05T12:04:00.000Z',
    })

    // #when
    show('/receipts')

    // #then
    expect(await screen.findByText(/^Added Jan \d, \d{1,2}:\d{2}\s[AP]M$/)).toBeTruthy()
    expect(await screen.findByText(/^Added Feb \d, \d{1,2}:\d{2}\s[AP]M$/)).toBeTruthy()
  })
})

describe('the pictures in the tray', () => {
  it('open the receipt they show', async () => {
    // #given
    const { db, state } = getTestDb()
    await createReceipt(db, state.userId, newReceipt(ID_A))
    show('/receipts')

    // #when
    fireEvent.click(await screen.findByRole('button', { name: 'Open receipt' }))

    // #then
    expect(await amount()).toBeTruthy()
  })
})

describe('emailing receipts', () => {
  const ADDRESS = 'receipts@example.com'

  const text = (): string => document.body.textContent ?? ''

  const showBoth = async (): Promise<void> => {
    show('/receipts', <ReceiptSettingsCard />)
    await screen.findByText(/MB used/)
  }

  beforeEach(() => {
    config = { ...CONFIG, inboxAddress: ADDRESS }
    storeUserEmail('a@example.com')
  })

  afterEach(() => {
    Reflect.deleteProperty(navigator, 'clipboard')
  })

  it('is offered above the tray', async () => {
    await showBoth()

    expect(text()).toContain(`Or email them to ${ADDRESS} from a@example.com.`)
    expect(screen.getByRole('link', { name: ADDRESS })).toHaveAttribute('href', `mailto:${ADDRESS}`)
  })

  it('is explained in Settings', async () => {
    await showBoth()

    expect(text()).toContain(
      'Email receipts from a@example.com to this address. They wait in Receipts to review.',
    )
    expect(text()).toContain(
      'If your address is on your own domain, the domain needs a DMARC record. Without one, your emails are dropped without an answer.',
    )
  })

  it('says which address to send from when this device doesn’t know it', async () => {
    clearUserEmail()
    await showBoth()

    expect(text()).toContain(`Or email them to ${ADDRESS} from the address you sign in with.`)
    expect(text()).toContain('Email receipts from the address you sign in with to this address.')
  })

  it('copies the address', async () => {
    const writeText = vi.fn(async () => {})
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    await showBoth()
    press('Copy')

    expect(await screen.findByRole('button', { name: 'Copied' })).toBeTruthy()
    expect(writeText.mock.calls).toEqual([[ADDRESS]])
  })

  it.each([
    ['is off', { ...CONFIG, inboxAddress: null }],
    ['isn’t in the settings this device saved', CONFIG],
  ])('isn’t mentioned when it %s', async (_, without) => {
    config = without
    await showBoth()

    expect(text()).not.toMatch(/email/i)
  })
})

describe('an emailed receipt', () => {
  const EMAILED = { ...newReceipt(ID_A), details: { description: 'Your order' } }

  const showTray = async (input: NewReceipt): Promise<void> => {
    const { db, state } = getTestDb()
    await createReceipt(db, state.userId, input)
    show('/receipts')
    await screen.findByRole('button', { name: 'Review' })
  }

  it('shows its subject until the vendor is known', async () => {
    await showTray(EMAILED)

    expect(screen.getByText('Your order')).toBeTruthy()
  })

  it('shows the vendor once it’s known', async () => {
    await showTray({ ...EMAILED, details: { ...EMAILED.details, vendor: 'Corner Cafe' } })

    expect([screen.queryByText('Your order'), screen.getByText('Corner Cafe')]).toEqual([
      null,
      expect.anything(),
    ])
  })

  it('is a new receipt without a subject', async () => {
    await showTray(newReceipt(ID_A))

    expect(screen.getByText('New receipt')).toBeTruthy()
  })

  it('starts the expense with its subject', async () => {
    config = { ...CONFIG, scanning: false }
    await showTray(EMAILED)
    press('Review')

    expect((await screen.findByLabelText<HTMLInputElement>(/^Description/)).value).toBe(
      'Your order',
    )
  })
})

describe('the category of a receipt', () => {
  it('asks for one when nothing was suggested', async () => {
    // #given
    setScanChoice(getTestDb().state.userId, 'off')
    show()

    // #when
    await choose(pdf('bill.pdf'))
    await amount()

    // #then
    expect(screen.getByLabelText('Category').textContent).toBe('Choose a category')
  })
})

// Holds each upload until released, so a test can look while it is on its way.
function holdUploads(): () => Promise<void> {
  let release = (): void => {}
  const held = new Promise<void>((resolve) => (release = resolve))
  const answerOthers = vi.mocked(globalThis.fetch).getMockImplementation()!
  vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => {
    if (init?.method === 'PUT') await held
    return answerOthers(input, init)
  })
  return () =>
    act(async () => {
      release()
      await new Promise((resolve) => setTimeout(resolve, 50))
    })
}

function mostShown(name: string): () => number {
  let most = 0
  const count = (): void => {
    most = Math.max(most, screen.queryAllByRole('button', { name, hidden: true }).length)
  }
  new MutationObserver(count).observe(document.body, { childList: true, subtree: true })
  return () => most
}

describe('storing a file', () => {
  let stored: StoredFile | undefined
  const waitingNow = () => waitingReceipts.list(getTestDb().state.userId)

  function Store(): ReactNode {
    const receipts = useReceipts()
    async function store(): Promise<void> {
      stored = await receipts!.storeFile(pdf('bill.pdf'), null)
    }
    return (
      receipts && (
        <>
          <button onClick={() => void store()}>store</button>
          <p>{receipts.waiting.length} waiting</p>
        </>
      )
    )
  }

  async function store(): Promise<void> {
    stored = undefined
    show('/', <Store />)
    fireEvent.click(await screen.findByRole('button', { name: 'store' }))
  }

  const failUpload = () =>
    vi.spyOn(getTestDb().db, 'transaction').mockRejectedValue(new Error('database is locked'))

  it('lists the file before its upload ends', async () => {
    // #given
    const release = holdUploads()

    // #when
    await store()

    // #then
    expect(await screen.findByText('1 waiting')).toBeTruthy()
    await release()
  })

  it('says the file was saved when the upload throws', async () => {
    // #given
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    failUpload()

    // #when
    await store()

    // #then
    await waitFor(async () => expect(stored).toEqual({ id: (await waitingNow())[0]?.id }))
    expect(logged).toHaveBeenCalled()
  })

  it('says the file was saved when refreshing the lists throws', async () => {
    // #given
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    upload = () => {
      vi.spyOn(waitingReceipts, 'list').mockRejectedValue(new Error('storage closed'))
      return new Response('{"ok":true}')
    }

    // #when
    await store()

    // #then
    await waitFor(() => expect(stored).toHaveProperty('id'))
    expect(logged).toHaveBeenCalled()
  })

  it('says the file wasn’t saved when the device can’t keep it', async () => {
    // #given
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(waitingReceipts, 'put').mockRejectedValue(new Error('quota'))

    // #when
    await store()

    // #then
    await waitFor(() =>
      expect(stored).toEqual({ problem: 'Couldn’t save this file on your device. Try again.' }),
    )
  })

  it('keeps the server’s reason on a file it refuses', async () => {
    // #given
    upload = () =>
      new Response(JSON.stringify({ error: 'Receipt storage is full', code: 'storage_full' }), {
        status: 413,
      })

    // #when
    await store()

    // #then
    await waitFor(() => expect(stored).toHaveProperty('id'))
    expect((await waitingNow())[0].problem).toBe('Receipt storage is full')
  })

  it('opens the form, with no failure notice, when the upload throws', async () => {
    // #given
    vi.spyOn(console, 'error').mockImplementation(() => {})
    setScanChoice(getTestDb().state.userId, 'off')
    show()
    await screen.findByRole('button', { name: 'Add receipt' })
    failUpload()

    // #when
    await choose(pdf('bill.pdf'))

    // #then
    expect(await screen.findByText(/Waiting to upload/)).toBeTruthy()
    expect(screen.queryByText('Not added')).toBeNull()
  })

  it('doesn’t reopen a form the person opened and closed during the upload', async () => {
    // #given
    setScanChoice(getTestDb().state.userId, 'off')
    const release = holdUploads()
    show('/receipts')
    await choose(pdf('bill.pdf'))
    fireEvent.click(await screen.findByRole('button', { name: 'Review' }))
    await amount()
    press('Cancel')

    // #when
    await release()

    // #then
    expect(screen.queryByLabelText(/^Amount/)).toBeNull()
  })

  it('doesn’t open a form for a receipt removed during its upload', async () => {
    // #given
    setScanChoice(getTestDb().state.userId, 'off')
    const release = holdUploads()
    show('/receipts')
    await choose(pdf('bill.pdf'))
    fireEvent.click(await screen.findByRole('button', { name: 'Remove' }))
    await waitFor(async () => expect(await waitingNow()).toEqual([]))

    // #when
    await release()

    // #then
    expect(screen.queryByRole('dialog', { hidden: true })).toBeNull()
  })

  it('never lists a receipt twice while it goes from waiting to uploaded', async () => {
    // #given
    setScanChoice(getTestDb().state.userId, 'off')
    const release = holdUploads()
    show('/receipts')
    const most = mostShown('Remove')
    await choose(pdf('one.pdf'), pdf('two.pdf'))
    await screen.findByRole('button', { name: 'Remove' })

    // #when
    await release()

    // #then
    await waitFor(async () => expect(await waitingNow()).toEqual([]))
    await waitFor(() => expect(screen.getAllByRole('button', { name: 'Remove' })).toHaveLength(2))
    expect(most()).toBe(2)
  })

  it('never shows an expense’s receipt twice while it uploads', async () => {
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
    const expense = await saveNewExpense(db, state.userId, {
      panelId: panel.id,
      categoryId: category.id,
      amount: 1250,
      currency: 'USD',
      date: '2026-01-05',
    })
    const release = holdUploads()
    show('/', <ExpenseReceipts expenseKey={expense.id} amount={1250} currency="USD" />)
    const most = mostShown('Remove receipt')
    fireEvent.change(await screen.findByLabelText('Add receipt', { selector: 'input[multiple]' }), {
      target: { files: [pdf('bill.pdf')] },
    })
    await screen.findByText('Waiting to upload')

    // #when
    await release()

    // #then
    await waitFor(() => expect(screen.queryByText('Waiting to upload')).toBeNull())
    await screen.findByRole('button', { name: 'Remove receipt' })
    expect(most()).toBe(1)
  })
})
