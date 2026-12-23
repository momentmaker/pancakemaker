import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import type { ReactNode } from 'react'
import { Link, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { saveNewExpense } from '@pancakemaker/ledger/save-expense'
import { ExpenseEditorProvider } from '../hooks/useExpenseEditor.js'
import { ReceiptsProvider } from '../hooks/useReceipts.js'
import type { AiBatch, ExpectedReceipt } from '../sync/ai-api.js'
import { clearToken, clearUserEmail, storeToken, storeUserEmail } from '../sync/api-client.js'
import { useSync } from '../sync/SyncContext.js'
import { installFakeSyncServer, type FakeSyncServer } from '../sync/test-sync-server.js'
import { waitingReceipts } from '../sync/waiting-receipts.js'
import { getTestDb, renderWithProviders, setupTestDb } from '../test-utils.js'
import { ExpectedReceipts } from './ExpectedReceipts.js'

const CONFIG = {
  receipts: true,
  scanning: true,
  limits: { scansPerMonth: 100, storageBytes: 1024 ** 3, fileBytes: 5 * 1024 ** 2 },
  usage: { scansThisMonth: 0, storageBytes: 0 },
}

const batch = (changes: Partial<AiBatch> = {}): AiBatch => ({
  id: 'batch-1',
  app: 'Example AI',
  summary: 'Add December',
  created_at: '2026-12-23T06:00:00.000Z',
  undone_at: null,
  changes: 0,
  not_undone: 0,
  can_undo: true,
  waiting_receipts: 3,
  ...changes,
})

type Expense = NonNullable<ExpectedReceipt['expense']>

const expected = (
  id: string,
  file_name: string,
  expense: Partial<Expense> | null = {},
  read: Partial<ExpectedReceipt> = {},
): ExpectedReceipt => ({
  id,
  file_name,
  vendor: 'Corner Cafe',
  date: '2026-12-10',
  total: '4.50',
  currency: 'USD',
  expense: expense && {
    date: '2026-12-10',
    amount: '4.50',
    currency: 'USD',
    description: `Expense ${id}`,
    category: 'Food',
    receipts: 0,
    ...expense,
  },
  ...read,
})

let lastSize = 0
// Each file has its own size, because one with the same name, size and time is the same file.
const file = (name: string, type = ''): File => new File(['x'.repeat(++lastSize)], name, { type })
const pdf = (name: string): File => file(name, 'application/pdf')

type Answer = () => Response | Promise<Response>

const json =
  (body: unknown, status = 200): Answer =>
  () =>
    new Response(JSON.stringify(body), { status })

const offline: Answer = () => Promise.reject(new TypeError('Failed to fetch'))
const received = json({ status: 'attached' })
const refused = (code: string, status: number): Answer => json({ error: 'Refused', code }, status)

function held(): { answer: Answer; release: (answer?: Answer) => Promise<void> } {
  let resolve: (response: Response) => void = () => {}
  const promise = new Promise<Response>((done) => {
    resolve = done
  })
  return {
    answer: () => promise,
    release: async (answer = received) => {
      const response = await answer()
      await act(async () => resolve(response))
    },
  }
}

interface FakeServer {
  list: Answer
  /** Answers by expected ID. The others are received. */
  files: Record<string, Answer>
  sent: { id: string; bytes: number; type: string }[]
  lists: number
  /** The answer to a file for Receipts to review. */
  store: Answer
  stored: number
  scans: number
  sync: FakeSyncServer
}

let server: FakeServer

function installServer(): FakeServer {
  const sync = installFakeSyncServer()
  const syncFetch = vi.mocked(globalThis.fetch).getMockImplementation()!
  const fake: FakeServer = {
    list: json({ batch: batch(), waiting: [] }),
    files: {},
    sent: [],
    lists: 0,
    store: json({ ok: true }),
    stored: 0,
    scans: 0,
    sync,
  }
  vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => {
    const { pathname } = new URL(String(input))
    if (sync.rejectedPaths.includes(pathname)) return syncFetch(input, init)
    const [, id] = /^\/ai\/expected\/([^/]+)\/file$/.exec(pathname) ?? []
    if (id && init?.method === 'PUT') {
      const { 'Content-Type': type } = init.headers as Record<string, string>
      fake.sent.push({ id, bytes: (init.body as ArrayBuffer).byteLength, type })
      return (fake.files[id] ?? received)()
    }
    if (pathname.startsWith('/ai/expected/')) {
      fake.lists++
      return fake.list()
    }
    if (pathname === '/receipts/config') return new Response(JSON.stringify(CONFIG))
    if (pathname.endsWith('/scan')) fake.scans++
    if (pathname.startsWith('/receipts/') && init?.method === 'PUT') {
      fake.stored++
      return fake.store()
    }
    return syncFetch(input, init)
  })
  return fake
}

const waitFor3 = [
  expected('tea', 'tea.pdf'),
  expected('bread', 'bread.pdf'),
  expected('books', 'books.pdf'),
]

const listing = (...waiting: ExpectedReceipt[]): Answer => json({ batch: batch(), waiting })

function SyncProbe(): ReactNode {
  return <p>sync {useSync().status}</p>
}

function renderPage(options = {}): void {
  renderWithProviders(
    <>
      <Routes>
        <Route
          path="/receipts/from-ai/:batch"
          element={
            <ReceiptsProvider>
              <ExpenseEditorProvider>
                <ExpectedReceipts />
              </ExpenseEditorProvider>
            </ReceiptsProvider>
          }
        />
        <Route path="/elsewhere" element={<p>Another page</p>} />
      </Routes>
      <Link to="/receipts/from-ai/batch-2">Another batch</Link>
      <Link to="/elsewhere">Leave this page</Link>
      <SyncProbe />
    </>,
    '/receipts/from-ai/batch-1',
    options,
  )
}

async function openPage(...waiting: ExpectedReceipt[]): Promise<void> {
  server.list = listing(...waiting)
  renderPage()
  await screen.findByRole('list', { name: 'Waiting for a file' })
  await screen.findByText('sync synced')
}

const chooseButton = (): HTMLElement => screen.getByLabelText('Choose files')

async function chooseFiles(...files: File[]): Promise<void> {
  await act(async () => {
    fireEvent.change(chooseButton(), { target: { files } })
  })
}

const settled = (ms = 0): Promise<void> => act(() => new Promise((done) => setTimeout(done, ms)))

async function follow(name: string): Promise<void> {
  await act(async () => {
    fireEvent.click(screen.getByRole('link', { name }))
  })
}

const sentTo = (): string[] => server.sent.map(({ id }) => id)

const waitingList = (): HTMLElement => screen.getByRole('list', { name: 'Waiting for a file' })
const unpairedList = (): HTMLElement =>
  screen.getByRole('list', { name: 'Choose the expense for each file' })
const failedList = (): HTMLElement => screen.getByRole('list', { name: 'Not added' })
const addedList = (): HTMLElement => screen.getByRole('list', { name: 'Added on this visit' })
const queryAddedList = (): HTMLElement | null =>
  screen.queryByRole('list', { name: 'Added on this visit' })

const pick = (name: string, id: string): void => {
  fireEvent.change(screen.getByRole('combobox', { name: `Expense for ${name}` }), {
    target: { value: id },
  })
}

async function press(name: string | RegExp, scope: HTMLElement = document.body): Promise<void> {
  const button = within(scope).getByRole('button', { name })
  button.focus()
  await act(async () => {
    fireEvent.click(button)
  })
}

const optionTexts = (name: string): (string | null)[] =>
  within(screen.getByRole('combobox', { name: `Expense for ${name}` }))
    .getAllByRole('option')
    .map((option) => option.textContent)

/** Decodes every photo, and saves it as a JPEG of 2,000 bytes. */
function installCamera(): void {
  vi.stubGlobal('createImageBitmap', async () => ({ width: 3000, height: 4000, close: () => {} }))
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    fillRect: () => {},
    drawImage: () => {},
  } as unknown as ReturnType<HTMLCanvasElement['getContext']>)
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((done) =>
    done(new Blob([new Uint8Array(2000)])),
  )
}

beforeEach(async () => {
  localStorage.clear()
  const { state } = await setupTestDb()
  for (const { id } of await waitingReceipts.list(state.userId)) await waitingReceipts.remove(id)
  server = installServer()
  storeToken('test-token')
  storeUserEmail('a@example.com')
  let urls = 0
  URL.createObjectURL = vi.fn(() => `blob:photo-${++urls}`)
  URL.revokeObjectURL = vi.fn()
  vi.spyOn(console, 'log').mockImplementation(() => {})
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('the list of what is waiting', () => {
  it('shows the date, name and amount of each expense, and its file name', async () => {
    // #when
    await openPage(expected('tea', 'tea.pdf', { description: 'Green tea' }))

    // #then
    const row = within(waitingList()).getByRole('listitem')
    for (const text of ['Dec 10, 2026', 'Green tea', '$4.50', 'tea.pdf']) {
      expect(row).toHaveTextContent(text)
    }
  })

  it('names the app and what it said about the batch', async () => {
    await openPage(...waitFor3)
    expect(screen.getByText('Example AI').tagName).toBe('BDI')
    expect(screen.getByText('Add December').tagName).toBe('BDI')
  })

  it('says when an expense has a receipt already', async () => {
    await openPage(expected('tea', 'tea.pdf', { receipts: 1 }))
    expect(waitingList()).toHaveTextContent('It has a receipt already')
  })

  it('says where the file of a deleted expense goes, and what the AI read on it', async () => {
    // #when
    await openPage(expected('tea', 'tea.pdf', null))

    // #then
    expect(waitingList()).toHaveTextContent('Its file goes to Receipts to review')
    expect(within(waitingList()).getByText('Corner Cafe').tagName).toBe('BDI')
  })

  it('shows what the AI read only where the rest doesn’t tell two expenses apart', async () => {
    // #given
    const same = { description: 'Lunch' }
    await openPage(
      expected('one', 'image.jpg', same, { vendor: 'Example Diner' }),
      expected('two', 'image.jpg', same, { vendor: 'Corner Cafe' }),
      expected('three', 'three.jpg', same, { vendor: 'Example Books' }),
    )

    // #then
    expect(screen.getByText('Example Diner')).toBeInTheDocument()
    expect(screen.getByText('Corner Cafe')).toBeInTheDocument()
    expect(screen.queryByText('Example Books')).not.toBeInTheDocument()
  })

  it('offers to load again when it could not be loaded', async () => {
    // #given
    server.list = offline
    renderPage()
    await screen.findByText(/Couldn’t load what is waiting. Check your internet connection/)

    // #when
    server.list = listing(...waitFor3)
    await press('Try again')

    // #then
    expect(within(waitingList()).getAllByRole('listitem')).toHaveLength(3)
    expect(screen.getByRole('heading', { level: 1 })).toHaveFocus()
  })
})

describe('loading the list again', () => {
  it('says when the list on screen may be old, and loads it on request', async () => {
    // #given
    await openPage(...waitFor3)
    server.list = offline
    await act(async () => {
      fireEvent(document, new Event('visibilitychange'))
    })
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'This list may be out of date. Check your internet connection, then try again.',
    )
    expect(within(waitingList()).getAllByRole('listitem')).toHaveLength(3)

    // #when
    server.list = listing(...waitFor3.slice(1))
    await press('Try again')

    // #then
    expect(within(waitingList()).getAllByRole('listitem')).toHaveLength(2)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 1 })).toHaveFocus()
  })
})

describe('adding files', () => {
  it('sends each file to its expense by name', async () => {
    // #given
    await openPage(...waitFor3)

    // #when
    await chooseFiles(pdf('books.pdf'), pdf('TEA.PDF'))
    await screen.findByText(/2 receipts were added/)

    // #then
    expect(sentTo()).toEqual(['books', 'tea'])
    expect(within(waitingList()).getAllByRole('listitem')).toHaveLength(1)
  })

  it('says how far it is', async () => {
    // #given
    const [first, second] = [held(), held()]
    server.files = { tea: first.answer, bread: second.answer }
    await openPage(...waitFor3)

    // #when
    await chooseFiles(pdf('tea.pdf'), pdf('bread.pdf'))

    // #then
    const status = await screen.findByText('Adding 1 of 2…')
    expect(status.closest('[role="status"]')).not.toBeNull()
    await first.release()
    expect(await screen.findByText('Adding 2 of 2…')).toBeInTheDocument()
    expect(sentTo()).toEqual(['tea', 'bread'])
  })

  it('syncs this device once when the files are through', async () => {
    // #given
    await openPage(...waitFor3)
    await settled(20)
    const before = server.sync.pullCursors.length

    // #when
    await chooseFiles(pdf('tea.pdf'), pdf('bread.pdf'), pdf('books.pdf'))
    await screen.findByText(/3 receipts were added/)
    await settled(50)

    // #then
    expect(server.sync.pullCursors.length - before).toBe(1)
  })

  it('says when nothing is waiting any more, with the way to AI activity', async () => {
    // #given
    await openPage(expected('tea', 'tea.pdf'))
    chooseButton().focus()

    // #when
    await chooseFiles(pdf('tea.pdf'))

    // #then
    expect(await screen.findByText('Nothing is waiting any more.')).toBeInTheDocument()
    expect(screen.getByText(/1 receipt was added to its expense/)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'See AI activity' })).toHaveAttribute(
      'href',
      '/settings/ai-activity',
    )
    expect(screen.queryByLabelText('Choose files')).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 1 })).toHaveFocus()
  })

  it('counts a file for a deleted expense as in Receipts to review', async () => {
    // #given
    server.files = { tea: json({ status: 'in_tray' }) }
    await openPage(expected('tea', 'tea.pdf', null), expected('bread', 'bread.pdf'))

    // #when
    await chooseFiles(pdf('tea.pdf'))

    // #then
    expect(await screen.findByText(/1 file is in Receipts to review/)).toBeInTheDocument()
  })

  it('shrinks a photo before it is sent', async () => {
    // #given
    installCamera()
    await openPage(expected('tea', 'IMG_1.jpg'))
    const photo = new File([new Uint8Array(9000)], 'IMG_1.HEIC', { type: 'image/heic' })

    // #when
    await chooseFiles(photo)
    await screen.findByText(/1 receipt was added/)

    // #then
    expect(server.sent).toEqual([{ id: 'tea', bytes: 2000, type: 'image/jpeg' }])
  })
})

describe('dropping files', () => {
  const folder = { kind: 'file', webkitGetAsEntry: () => ({ isDirectory: true }) }
  const plain = { kind: 'file', webkitGetAsEntry: () => ({ isDirectory: false }) }

  async function drop(files: File[], items = files.map(() => plain)): Promise<void> {
    await act(async () => {
      fireEvent.drop(document.body, { dataTransfer: { types: ['Files'], files, items } })
    })
  }

  it('takes files dropped anywhere on the page', async () => {
    // #given
    await openPage(...waitFor3)

    // #when
    await drop([pdf('tea.pdf'), pdf('bread.pdf')])

    // #then
    expect(await screen.findByText(/2 receipts were added/)).toBeInTheDocument()
  })

  it('keeps the browser from opening a dropped file instead', async () => {
    // #given
    await openPage(...waitFor3)
    const dataTransfer = { types: ['Files'], files: [], items: [] }

    // #then
    expect(fireEvent.dragOver(document.body, { dataTransfer })).toBe(false)
    expect(fireEvent.dragOver(document.body, { dataTransfer: { types: ['text/plain'] } })).toBe(
      true,
    )
  })

  it('keeps the browser from opening a file dropped after the last one was added', async () => {
    // #given
    await openPage(expected('tea', 'tea.pdf'))
    await chooseFiles(pdf('tea.pdf'), pdf('scan 1.pdf'))
    await screen.findByText('Nothing is waiting any more.')
    const dataTransfer = { types: ['Files'], files: [], items: [] }
    expect(fireEvent.dragOver(document.body, { dataTransfer })).toBe(false)

    // #when
    await drop([pdf('scan 2.pdf')])

    // #then
    const left = screen.getByRole('list', { name: 'Files without an expense' })
    expect(within(left).getAllByRole('listitem')).toHaveLength(2)
  })

  it('no longer speaks of a folder once files are chosen', async () => {
    // #given
    await openPage(...waitFor3)
    await drop([file('receipts')], [folder])
    expect(screen.getByText(/Open the folder/)).toBeInTheDocument()

    // #when
    await chooseFiles(pdf('tea.pdf'))

    // #then
    expect(screen.queryByText(/Open the folder/)).not.toBeInTheDocument()
  })

  it('speaks of a folder also when nothing is waiting any more', async () => {
    // #given
    await openPage(expected('tea', 'tea.pdf'))
    await chooseFiles(pdf('tea.pdf'), pdf('scan.pdf'))
    await screen.findByText('Nothing is waiting any more.')

    // #when
    await drop([file('receipts')], [folder])

    // #then
    expect(screen.getByRole('alert')).toHaveTextContent('A folder can’t be added.')
    expect(screen.queryByLabelText('Choose files')).not.toBeInTheDocument()
  })

  it('explains that a folder can’t be dropped', async () => {
    // #given
    await openPage(...waitFor3)

    // #when
    await drop([file('receipts'), pdf('tea.pdf')], [folder, plain])

    // #then
    expect(await screen.findByText(/1 receipt was added/)).toBeInTheDocument()
    expect(screen.getByText(/Open the folder and drop the files in it/)).toBeInTheDocument()
    expect(screen.queryByText('receipts')).not.toBeInTheDocument()
  })
})

describe('a file without a pair', () => {
  const twins = [
    expected('one', 'image.jpg', { description: 'Green tea', amount: '4.50' }),
    expected('two', 'image.jpg', { description: 'Bread', amount: '3.00' }),
  ]

  it('is not sent, and shows its name', async () => {
    // #given
    await openPage(...twins)

    // #when
    await chooseFiles(pdf('scan.pdf'))

    // #then
    expect(within(unpairedList()).getAllByText('scan.pdf')[0].tagName).toBe('BDI')
    expect(screen.getByText('1 file has no expense yet.')).toBeInTheDocument()
    expect(server.sent).toEqual([])
  })

  it('goes to the expense that the person picks', async () => {
    // #given
    await openPage(...twins)
    await chooseFiles(pdf('scan.pdf'))
    expect(screen.getByRole('button', { name: 'Add' })).toBeDisabled()

    // #when
    pick('scan.pdf', 'two')
    expect(server.sent).toEqual([])
    await press('Add')
    await screen.findByText(/1 receipt was added/)

    // #then
    expect(sentTo()).toEqual(['two'])
  })

  it('tells the expenses apart in its list', async () => {
    // #given
    await openPage(...twins)

    // #when
    await chooseFiles(pdf('scan.pdf'))

    // #then
    const [, first] = optionTexts('scan.pdf')
    for (const text of ['Dec 10, 2026', '$4.50', 'Green tea', 'image.jpg']) {
      expect(first).toContain(text)
    }
  })

  it('is no longer offered an expense that got another file', async () => {
    // #given
    server.files = { one: held().answer }
    await openPage(...twins)
    await chooseFiles(pdf('scan 1.pdf'), pdf('scan 2.pdf'))
    pick('scan 2.pdf', 'one')

    // #when
    pick('scan 1.pdf', 'one')
    await press('Add', within(unpairedList()).getAllByRole('listitem')[0])

    // #then
    expect(optionTexts('scan 2.pdf')).toHaveLength(2)
    expect(screen.getByRole('combobox', { name: 'Expense for scan 2.pdf' })).toHaveValue('')
  })

  it('moves focus to the next one, then to the heading', async () => {
    // #given
    await openPage(...twins)
    await chooseFiles(pdf('scan 1.pdf'), pdf('scan 2.pdf'))

    // #when
    pick('scan 1.pdf', 'one')
    await press('Add', within(unpairedList()).getAllByRole('listitem')[0])

    // #then
    expect(within(unpairedList()).getByRole('listitem')).toHaveFocus()
    pick('scan 2.pdf', 'two')
    await press('Add')
    expect(screen.getByRole('heading', { level: 1 })).toHaveFocus()
  })

  it('moves focus to the first one after the last in the list', async () => {
    // #given
    await openPage(...twins)
    await chooseFiles(pdf('scan 1.pdf'), pdf('scan 2.pdf'), pdf('scan 3.pdf'))

    // #when
    pick('scan 3.pdf', 'one')
    await press('Add', within(unpairedList()).getAllByRole('listitem')[2])

    // #then
    expect(within(unpairedList()).getAllByRole('listitem')[0]).toHaveFocus()
  })

  it('can stay in Receipts to review, without a scan', async () => {
    // #given
    await openPage(...twins)
    await chooseFiles(pdf('scan.pdf'))

    // #when
    await press('Leave in Receipts to review')

    // #then
    expect(await screen.findByText(/1 file is in Receipts to review/)).toBeInTheDocument()
    const rows = await getTestDb().db.query<{ expense_key: string | null }>(
      'SELECT expense_key FROM receipts',
    )
    expect(rows).toEqual([{ expense_key: null }])
    expect(server).toMatchObject({ stored: 1, scans: 0, sent: [] })
  })

  it('can stay in Receipts to review with all the others', async () => {
    // #given
    await openPage(...twins)
    await chooseFiles(pdf('scan 1.pdf'), pdf('scan 2.pdf'), pdf('scan 3.pdf'))

    // #when
    await press(/Leave all/)

    // #then
    expect(await screen.findByText(/3 files are in Receipts to review/)).toBeInTheDocument()
    expect(server.stored).toBe(3)
    expect(screen.getByRole('heading', { level: 1 })).toHaveFocus()
  })
})

describe('where the files went', () => {
  it('shows each file with the name, date and amount of its expense', async () => {
    // #given
    await openPage(
      expected('tea', 'tea.pdf', { description: 'Green tea', amount: '6.20', date: '2026-12-14' }),
      expected('bread', 'bread.pdf'),
    )
    expect(queryAddedList()).toBeNull()

    // #when
    await chooseFiles(pdf('TEA.pdf'))
    await screen.findByText(/1 receipt was added/)

    // #then
    const row = within(addedList()).getByRole('listitem')
    for (const text of ['TEA.pdf', 'Green tea', 'Dec 14, 2026', '$6.20']) {
      expect(row).toHaveTextContent(text)
    }
  })

  it('shows the files in Receipts to review too', async () => {
    // #given
    server.files = { gone: json({ status: 'in_tray' }) }
    await openPage(expected('gone', 'gone.pdf', null), expected('tea', 'tea.pdf'))
    await chooseFiles(pdf('gone.pdf'), pdf('scan.pdf'))
    await screen.findByText(/1 file is in Receipts to review/)

    // #when
    await press('Leave in Receipts to review')
    await screen.findByText(/2 files are in Receipts to review/)

    // #then
    const [gone, scan] = within(addedList()).getAllByRole('listitem')
    expect(gone).toHaveTextContent('Receipts to review')
    expect(gone).toHaveTextContent('gone.pdf')
    expect(gone).toHaveTextContent('Its expense was deleted.')
    expect(scan).toHaveTextContent('scan.pdf')
    expect(scan).not.toHaveTextContent('Its expense was deleted.')
  })

  it('opens the expense once its receipt was synced, so that it can be put right', async () => {
    // #given
    const { db, state } = getTestDb()
    const [panel] = await db.query<{ id: string }>('SELECT id FROM panels WHERE route_id = ?', [
      state.personalRouteId,
    ])
    const [category] = await db.query<{ id: string }>(
      'SELECT id FROM categories WHERE route_id = ?',
      [state.personalRouteId],
    )
    const expense = await saveNewExpense(db, state.userId, {
      panelId: panel.id,
      categoryId: category.id,
      amount: 450,
      currency: 'USD',
      date: '2026-12-10',
      description: 'Green tea',
    })
    const now = new Date().toISOString()
    const receipt = {
      id: 'tea',
      expense_key: expense.id,
      content_type: 'application/pdf',
      byte_size: 1,
      created_at: now,
      updated_at: now,
    }
    server.files.tea = () => {
      server.sync.entries.push({
        id: 'entry-1',
        table_name: 'receipts',
        record_id: 'tea',
        action: 'create',
        payload: JSON.stringify(receipt),
        local_timestamp: now,
        server_timestamp: new Date().toISOString(),
      })
      return received()
    }
    await openPage(expected('tea', 'tea.pdf', { description: 'Green tea' }))

    // #when
    await chooseFiles(pdf('tea.pdf'))
    fireEvent.click(await screen.findByRole('button', { name: 'Green tea' }))

    // #then
    // jsdom doesn’t show dialogs.
    const remove = await screen.findByRole('button', { name: 'Remove receipt', hidden: true })
    expect(remove.closest('dialog')).toBeInTheDocument()
  })
})

describe('taking a file off the page', () => {
  it('forgets a file without an expense, and says so with its name', async () => {
    // #given
    await openPage(...waitFor3)
    await chooseFiles(pdf('scan 1.pdf'), pdf('scan 2.pdf'))

    // #when
    await press('Take off without adding: scan 1.pdf')

    // #then
    expect(within(unpairedList()).getByRole('listitem')).toHaveTextContent('scan 2.pdf')
    expect(within(unpairedList()).getByRole('listitem')).toHaveFocus()
    expect(server).toMatchObject({ sent: [], stored: 0 })
    expect(queryAddedList()).toBeNull()
  })

  it('forgets a file that failed, then moves focus to the heading', async () => {
    // #given
    server.files = { tea: refused('wrong_type', 415) }
    await openPage(...waitFor3)
    await chooseFiles(pdf('tea.pdf'))
    await screen.findByText('1 file wasn’t added.')

    // #when
    await press('Take off without adding: tea.pdf', failedList())

    // #then
    expect(screen.queryByRole('list', { name: 'Not added' })).toBeNull()
    expect(sentTo()).toEqual(['tea'])
    expect(screen.getByRole('heading', { level: 1 })).toHaveFocus()
  })

  it('works when nothing is waiting any more', async () => {
    // #given
    await openPage(expected('tea', 'tea.pdf'))
    await chooseFiles(pdf('tea.pdf'), pdf('scan.pdf'))
    await screen.findByText('Nothing is waiting any more.')

    // #when
    await press('Take off without adding: scan.pdf')

    // #then
    expect(screen.queryByText('scan.pdf')).not.toBeInTheDocument()
    expect(addedList()).toHaveTextContent('tea.pdf')
  })
})

describe('a PDF without a pair', () => {
  const pdfLink = (name: string): HTMLElement =>
    screen.getByRole('link', { name: `Open PDF: ${name}` })
  const revoked = (): string[] =>
    vi.mocked(URL.revokeObjectURL).mock.calls.map(([url]) => url as string)

  it('opens in a new tab, always as a PDF', async () => {
    // #given
    await openPage(...waitFor3)

    // #when
    await chooseFiles(file('scan.pdf', 'text/html'))

    // #then
    expect(pdfLink('scan.pdf')).toHaveAttribute('href', 'blob:photo-1')
    expect(pdfLink('scan.pdf')).toHaveAttribute('target', '_blank')
    expect(pdfLink('scan.pdf')).toHaveAttribute('rel', 'noopener noreferrer')
    const [[blob]] = vi.mocked(URL.createObjectURL).mock.calls
    expect(blob).toMatchObject({ type: 'application/pdf' })
  })

  it('stays open while its file is sent, and is released once it was added', async () => {
    // #given
    const answer = held()
    server.files = { tea: answer.answer }
    await openPage(...waitFor3)
    await chooseFiles(pdf('scan.pdf'))
    const url = pdfLink('scan.pdf').getAttribute('href')

    // #when
    pick('scan.pdf', 'tea')
    await press('Add')
    expect(revoked()).toEqual([])
    await answer.release()
    await screen.findByText(/1 receipt was added/)

    // #then
    expect(revoked()).toEqual([url])
  })

  it('is released when its file is taken off', async () => {
    // #given
    await openPage(...waitFor3)
    await chooseFiles(pdf('scan 1.pdf'), pdf('scan 2.pdf'))
    const url = pdfLink('scan 1.pdf').getAttribute('href')

    // #when
    await press('Take off without adding: scan 1.pdf')

    // #then
    expect(revoked()).toEqual([url])
  })

  it('is released when the person leaves the page', async () => {
    // #given
    server.list = listing(...waitFor3)
    renderPage({ reactStrictMode: true })
    await screen.findByRole('list', { name: 'Waiting for a file' })
    await chooseFiles(pdf('scan.pdf'))

    // #when
    await follow('Leave this page')

    // #then
    const created = vi.mocked(URL.createObjectURL).mock.results.map(({ value }) => value as string)
    expect(created.length).toBeGreaterThan(0)
    expect(revoked()).toEqual(created)
  })
})

describe('the picture of a photo', () => {
  const photo = (name: string): File => file(name, 'image/jpeg')

  it('shows for a photo, not for a PDF', async () => {
    // #given
    await openPage(...waitFor3)

    // #when
    await chooseFiles(photo('image.jpg'), pdf('scan.pdf'))

    // #then
    const [first, second] = within(unpairedList()).getAllByRole('listitem')
    expect(first.querySelector('img')).toHaveAttribute('src', 'blob:photo-1')
    expect(second.querySelector('img')).toBeNull()
  })

  it('gives way to the name alone when the browser can’t show it', async () => {
    // #given
    await openPage(...waitFor3)
    await chooseFiles(file('IMG_1.HEIC'))

    // #when
    fireEvent.error(unpairedList().querySelector('img')!)

    // #then
    expect(unpairedList().querySelector('img')).toBeNull()
    expect(within(unpairedList()).getAllByText('IMG_1.HEIC')[0]).toBeInTheDocument()
  })

  it('can be made larger to read it', async () => {
    // #given
    await openPage(...waitFor3)
    await chooseFiles(photo('image.jpg'))

    // #when
    await press('Larger picture of image.jpg')

    // #then
    expect(screen.getByRole('button', { name: 'Larger picture of image.jpg' })).toHaveAttribute(
      'aria-expanded',
      'true',
    )
  })

  it('is released once the file is gone', async () => {
    // #given
    installCamera()
    server.list = listing(...waitFor3)
    renderPage({ reactStrictMode: true })
    await screen.findByRole('list', { name: 'Waiting for a file' })
    await chooseFiles(photo('image.jpg'))

    // #when
    await press('Leave in Receipts to review')
    await waitFor(() => expect(addedList()).toHaveTextContent('image.jpg'))

    // #then
    const created = vi.mocked(URL.createObjectURL).mock.results.map(({ value }) => value as string)
    const revoked = vi.mocked(URL.revokeObjectURL).mock.calls.map(([url]) => url)
    expect(created.length).toBeGreaterThan(0)
    expect(revoked).toEqual(created)
  })
})

describe('a file that fails', () => {
  it('stays with what to do, while the others go on', async () => {
    // #given
    server.files = { tea: refused('wrong_type', 415) }
    await openPage(...waitFor3)

    // #when
    await chooseFiles(pdf('tea.pdf'), pdf('bread.pdf'))
    await screen.findByText(/1 receipt was added/)

    // #then
    expect(failedList()).toHaveTextContent('tea.pdf')
    expect(failedList()).toHaveTextContent('Use a JPEG, PNG, WebP or PDF file.')
    expect(failedList()).toHaveTextContent('Expense tea')
    expect(screen.getByText('1 file wasn’t added.')).toBeInTheDocument()
  })

  it('can be tried again', async () => {
    // #given
    server.files = { tea: refused('busy', 503) }
    await openPage(...waitFor3)
    await chooseFiles(pdf('tea.pdf'))
    await screen.findByText(/Your devices were syncing/)

    // #when
    server.files = {}
    await press('Try again', failedList())

    // #then
    expect(await screen.findByText(/1 receipt was added/)).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 1 })).toHaveFocus()
  })

  it('can be tried again together with the others', async () => {
    // #given
    server.files = { tea: json({}, 500), bread: json({}, 500) }
    await openPage(...waitFor3)
    await chooseFiles(pdf('tea.pdf'), pdf('bread.pdf'))
    await screen.findByText('2 files weren’t added.')

    // #when
    server.files = {}
    await press('Try all again')

    // #then
    expect(await screen.findByText(/2 receipts were added/)).toBeInTheDocument()
  })

  it('stays when another file arrived for its expense', async () => {
    // #given
    await openPage(...waitFor3)
    const before = server.lists
    server.files = { tea: refused('already_received', 409) }

    // #when
    await chooseFiles(pdf('tea.pdf'))

    // #then
    await waitFor(() => expect(server.lists).toBe(before + 1))
    expect(unpairedList()).toHaveTextContent('Another file arrived for this expense already.')
    expect(optionTexts('tea.pdf')).toHaveLength(3)
    expect(screen.getByRole('button', { name: 'Leave in Receipts to review' })).toBeEnabled()
    expect(screen.queryByText(/was added/)).not.toBeInTheDocument()
  })

  it('counts as added when only the answer to its first try was lost', async () => {
    // #given
    server.files = { tea: offline }
    await openPage(...waitFor3)
    await chooseFiles(pdf('tea.pdf'))
    await screen.findByRole('alert')

    // #when
    server.files = { tea: refused('already_received', 409) }
    await press('Try again')

    // #then
    expect(await screen.findByText(/1 receipt was added/)).toBeInTheDocument()
  })

  it('says why it can’t stay in Receipts to review when this device can’t save it', async () => {
    // #given
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(waitingReceipts, 'put').mockRejectedValue(new Error('no space'))
    await openPage(...waitFor3)
    await chooseFiles(pdf('scan.pdf'))

    // #when
    await press('Leave in Receipts to review')

    // #then
    expect(await screen.findByText(/Couldn’t save this file on your device/)).toBeInTheDocument()
    expect(failedList()).toHaveTextContent('scan.pdf')
    expect(screen.queryByText(/is in Receipts to review/)).not.toBeInTheDocument()
  })

  it('loads the list again when its expense waits no more', async () => {
    // #given
    await openPage(...waitFor3)
    const before = server.lists
    server.files = { tea: refused('not_expected', 404) }
    server.list = listing(...waitFor3.slice(1))

    // #when
    await chooseFiles(pdf('tea.pdf'))

    // #then
    await waitFor(() => expect(server.lists).toBe(before + 1))
    expect(unpairedList()).toHaveTextContent('Its expense isn’t waiting for this file any more.')
    expect(optionTexts('tea.pdf')).toHaveLength(3)
  })

  it('offers its expense again when the AI asked for another file in its place', async () => {
    // #given
    await openPage(...waitFor3)
    server.files = { tea: refused('not_expected', 404) }
    const replaced = { ...waitFor3[0], id: 'tea-2', file_name: 'tea-new.pdf' }
    server.list = listing(replaced, ...waitFor3.slice(1))

    // #when
    await chooseFiles(pdf('tea.pdf'))

    // #then
    await waitFor(() =>
      expect(unpairedList()).toHaveTextContent('Its expense isn’t waiting for this file any more.'),
    )
    expect(optionTexts('tea.pdf')).toHaveLength(4)
  })
})

describe('when nothing more can be sent', () => {
  it('lets the rest wait after a lost connection, and goes on later', async () => {
    // #given
    server.files = { tea: offline }
    await openPage(...waitFor3)
    await chooseFiles(pdf('tea.pdf'), pdf('bread.pdf'))
    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('Check your internet connection')
    expect(alert).toHaveTextContent('2 files are still waiting here')
    expect(sentTo()).toEqual(['tea'])

    // #when
    server.files = {}
    await press('Try again')

    // #then
    expect(await screen.findByText(/2 receipts were added/)).toBeInTheDocument()
    expect(sentTo()).toEqual(['tea', 'tea', 'bread'])
    expect(screen.getByRole('heading', { level: 1 })).toHaveFocus()
  })

  it('lets the rest wait when storage is full', async () => {
    // #given
    server.files = { tea: json({ error: 'Receipt storage is full', code: 'storage_full' }, 413) }
    await openPage(...waitFor3)

    // #when
    await chooseFiles(pdf('tea.pdf'), pdf('bread.pdf'))

    // #then
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Receipt storage is full. Try again when there is space.',
    )
    expect(sentTo()).toEqual(['tea'])
  })

  it('stops when the server keeps no receipts', async () => {
    // #given
    server.files = { tea: refused('receipts_off', 404) }
    await openPage(...waitFor3)

    // #when
    await chooseFiles(pdf('tea.pdf'), pdf('bread.pdf'))

    // #then
    expect(await screen.findByRole('alert')).toHaveTextContent('This server doesn’t keep receipts.')
    expect(sentTo()).toEqual(['tea'])
    expect(screen.queryByRole('list', { name: 'Not added' })).not.toBeInTheDocument()
  })

  it('stops when the AI connection was turned off', async () => {
    // #given
    server.files = { tea: refused('ai_off', 404) }
    await openPage(...waitFor3)

    // #when
    await chooseFiles(pdf('tea.pdf'), pdf('bread.pdf'))

    // #then
    expect(await screen.findByText(/isn’t available on this server/)).toBeInTheDocument()
    await settled(20)
    expect(sentTo()).toEqual(['tea'])
  })

  it('lets the rest wait after 401, and signs out when the sign-in is really gone', async () => {
    // #given
    server.files = { tea: json({ error: 'Invalid token' }, 401) }
    await openPage(...waitFor3)
    server.sync.rejectedPaths = ['/auth/refresh', '/sync/push', '/sync/pull']

    // #when
    await chooseFiles(pdf('tea.pdf'), pdf('bread.pdf'))

    // #then
    expect(await screen.findByRole('link', { name: 'Sign in' })).toBeInTheDocument()
    expect(sentTo()).toEqual(['tea'])
  })

  it('stops when the account changed while files are sent', async () => {
    // #given
    const first = held()
    server.files = { tea: first.answer }
    await openPage(...waitFor3)
    await chooseFiles(pdf('tea.pdf'), pdf('bread.pdf'))
    await waitFor(() => expect(sentTo()).toEqual(['tea']))

    // #when
    storeUserEmail('b@example.com')
    server.list = json({ error: 'No batch has this ID' }, 404)
    await first.release()

    // #then
    expect(await screen.findByText(/Nothing is waiting here for/)).toHaveTextContent(
      'b@example.com',
    )
    await settled(20)
    expect(sentTo()).toEqual(['tea'])
  })
})

describe('when the account changes in between', () => {
  const signInAsAnother = (): void => {
    storeUserEmail('b@example.com')
    server.list = json({ error: 'No batch has this ID' }, 404)
  }

  const signOut = (): void => {
    clearToken()
    clearUserEmail()
  }

  it.each([
    ['another account signs in', signInAsAnother, /Nothing is waiting here for/],
    ['the person signs out', signOut, /open the link again/],
  ])('sends no file that is being prepared when %s', async (_, change, text) => {
    // #given
    let decode: () => void = () => {}
    installCamera()
    const bitmap = { width: 3000, height: 4000, close: () => {} }
    vi.stubGlobal(
      'createImageBitmap',
      () => new Promise((resolve) => (decode = () => resolve(bitmap))),
    )
    await openPage(expected('tea', 'tea.jpg'), expected('bread', 'bread.pdf'))
    await chooseFiles(file('tea.jpg', 'image/jpeg'), pdf('bread.pdf'))

    // #when
    change()
    await act(async () => decode())

    // #then
    expect(await screen.findByText(text)).toBeInTheDocument()
    await settled(20)
    expect(server.sent).toEqual([])
  })

  it.each([
    ['another account signs in', signInAsAnother, /Nothing is waiting here for/],
    ['the person signs out', signOut, /open the link again/],
  ])('leaves no more files in Receipts to review when %s', async (_, change, text) => {
    // #given
    const first = held()
    server.store = first.answer
    await openPage(...waitFor3)
    await chooseFiles(pdf('scan 1.pdf'), pdf('scan 2.pdf'))
    await press(/Leave all/)
    await waitFor(() => expect(server.stored).toBe(1))

    // #when
    change()
    await first.release(json({ ok: true }))

    // #then
    expect(await screen.findByText(text)).toBeInTheDocument()
    await settled(20)
    expect(server.stored).toBe(1)
    const { state } = getTestDb()
    expect(await waitingReceipts.list(state.userId)).toEqual([])
  })
})

describe('leaving with files in line', () => {
  it.each([
    ['another batch’s link', 'Another batch'],
    ['another page', 'Leave this page'],
  ])('still sends them after opening %s', async (_, link) => {
    // #given
    const first = held()
    server.files = { tea: first.answer }
    await openPage(...waitFor3)
    await chooseFiles(pdf('tea.pdf'), pdf('bread.pdf'), pdf('scan.pdf'))
    server.list = listing(expected('taxi', 'taxi.pdf'))

    // #when
    await follow(link)
    await first.release()

    // #then
    await waitFor(() => expect(sentTo()).toEqual(['tea', 'bread']))
  })

  it('starts empty on another batch’s page', async () => {
    // #given
    const first = held()
    server.files = { tea: first.answer }
    await openPage(...waitFor3)
    await chooseFiles(pdf('tea.pdf'), pdf('scan.pdf'))
    server.list = listing(expected('taxi', 'taxi.pdf'))

    // #when
    await follow('Another batch')
    await screen.findByText('Expense taxi')
    await first.release()

    // #then
    expect(screen.queryByText('scan.pdf')).not.toBeInTheDocument()
    expect(screen.queryByText(/added/)).not.toBeInTheDocument()
    expect(within(waitingList()).getAllByRole('listitem')).toHaveLength(1)
  })
})

describe('when there is nothing to do here', () => {
  it('asks a signed-out person to sign in and open the link again', async () => {
    // #given
    clearToken()
    clearUserEmail()

    // #when
    renderPage()

    // #then
    expect(screen.getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '/auth/login')
    expect(screen.getByText(/open the link again/)).toBeInTheDocument()
    await settled()
    expect(server.lists).toBe(0)
  })

  it('says for whom nothing is waiting when the batch is unknown', async () => {
    // #given
    server.list = json({ error: 'No batch has this ID' }, 404)

    // #when
    renderPage()

    // #then
    const text = await screen.findByText(/Nothing is waiting here for/)
    expect(text).toHaveTextContent('Nothing is waiting here for a@example.com.')
    expect(screen.getByText(/your AI is connected to this account/)).toBeInTheDocument()
    expect(screen.queryByLabelText('Choose files')).not.toBeInTheDocument()
  })

  it('says when the batch was undone', async () => {
    // #given
    const undone = batch({ changes: 3, not_undone: 0, undone_at: '2026-12-23T07:00:00.000Z' })
    server.list = json({ batch: undone, waiting: [] })

    // #when
    renderPage()

    // #then
    expect(await screen.findByText(/This batch was undone/)).toBeInTheDocument()
    expect(screen.queryByText('Nothing is waiting any more.')).not.toBeInTheDocument()
  })

  it('says when only the waiting was stopped', async () => {
    // #given
    server.list = json({ batch: batch({ undone_at: '2026-12-23T07:00:00.000Z' }), waiting: [] })

    // #when
    renderPage()

    // #then
    expect(await screen.findByText(/Pancakemaker stopped waiting/)).toBeInTheDocument()
  })

  describe('because the account has too much history', () => {
    const TOO_LONG = refused('history_too_long', 409)
    const TEXT =
      'Files can’t be added here, because this account has more history than an AI connection can read.'

    it('says so with what to do instead, without offering to load again', async () => {
      // #given
      server.list = TOO_LONG

      // #when
      renderPage()

      // #then
      expect(await screen.findByText(TEXT)).toBeInTheDocument()
      expect(
        screen.getByText('You can add each receipt to its expense yourself.'),
      ).toBeInTheDocument()
      expect(screen.queryByRole('button')).not.toBeInTheDocument()
      expect(screen.queryByText(/try again/i)).not.toBeInTheDocument()
      expect(screen.queryByLabelText('Choose files')).not.toBeInTheDocument()
    })

    it('sends no more files, and still offers to keep them', async () => {
      // #given
      await openPage(...waitFor3)
      server.files = { tea: TOO_LONG }
      server.list = TOO_LONG

      // #when
      await chooseFiles(pdf('tea.pdf'), pdf('bread.pdf'))

      // #then
      expect(await screen.findByText(TEXT)).toBeInTheDocument()
      expect(sentTo()).toEqual(['tea'])
      const left = screen.getByRole('list', { name: 'Files without an expense' })
      expect(within(left).getAllByText(/^It can’t be added here/)).toHaveLength(2)
      expect(screen.queryByText(/try again/i)).not.toBeInTheDocument()
      expect(screen.queryByRole('combobox')).not.toBeInTheDocument()
      await press(/Leave all/)
      expect(await screen.findByText(/2 files are in Receipts to review/)).toBeInTheDocument()
    })
  })

  it('sends no more files once the batch was undone, and still offers to keep them', async () => {
    // #given
    await openPage(...waitFor3)
    server.files = { tea: refused('not_expected', 404) }
    const undone = batch({ changes: 3, not_undone: 0, undone_at: '2026-12-23T07:00:00.000Z' })
    server.list = json({ batch: undone, waiting: [] })

    // #when
    await chooseFiles(pdf('tea.pdf'), pdf('bread.pdf'))

    // #then
    expect(await screen.findByText(/This batch was undone/)).toBeInTheDocument()
    expect(sentTo()).toEqual(['tea'])
    const left = screen.getByRole('list', { name: 'Files without an expense' })
    expect(within(left).getAllByRole('listitem')).toHaveLength(2)
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument()
    await press(/Leave all/)
    expect(await screen.findByText(/2 files are in Receipts to review/)).toBeInTheDocument()
  })

  it('doesn’t count what the undo removed', async () => {
    // #given
    server.files = { bread: json({ status: 'in_tray' }) }
    await openPage(...waitFor3)
    await chooseFiles(pdf('tea.pdf'), pdf('bread.pdf'))
    await screen.findByText(/1 receipt was added/)

    // #when
    const undone = batch({ changes: 3, not_undone: 0, undone_at: '2026-12-23T07:00:00.000Z' })
    server.list = json({ batch: undone, waiting: [] })
    fireEvent(document, new Event('visibilitychange'))

    // #then
    expect(await screen.findByText(/This batch was undone/)).toBeInTheDocument()
    expect(queryAddedList()).toBeNull()
    expect(screen.queryByText(/was added/)).not.toBeInTheDocument()
    expect(screen.queryByText(/in Receipts to review/)).not.toBeInTheDocument()
  })

  const UNDONE_AT = '2026-12-23T07:00:00.000Z'

  async function addTeaThenGetBatch(changes: Partial<AiBatch>): Promise<void> {
    await openPage(...waitFor3)
    await chooseFiles(pdf('tea.pdf'))
    await screen.findByText(/1 receipt was added/)
    server.list = json({ batch: batch({ undone_at: UNDONE_AT, ...changes }), waiting: [] })
    fireEvent(document, new Event('visibilitychange'))
  }

  it('still counts what was added when only the waiting stopped', async () => {
    // #when
    await addTeaThenGetBatch({ changes: 1, not_undone: 1 })

    // #then
    expect(await screen.findByText(/Pancakemaker stopped waiting/)).toBeInTheDocument()
    expect(screen.getByText('1 receipt was added to its expense.')).toBeInTheDocument()
  })

  it('says what was added before an undo that kept some changes', async () => {
    // #when
    await addTeaThenGetBatch({ changes: 3, not_undone: 1 })

    // #then
    expect(await screen.findByText(/This batch was undone/)).toBeInTheDocument()
    expect(
      screen.getByText('1 of its changes was kept. AI activity shows which.'),
    ).toBeInTheDocument()
    expect(screen.getByText('1 receipt was added before the undo.')).toBeInTheDocument()
  })

  it('says when the server has no AI connection', async () => {
    // #given
    server.list = refused('ai_off', 404)

    // #when
    renderPage()

    // #then
    expect(await screen.findByText(/isn’t available on this server/)).toBeInTheDocument()
  })
})
