import { screen, fireEvent, cleanup, waitFor, within, act } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { AiActivity } from './AiActivity.js'
import { storeToken, storeUserEmail, clearToken, clearUserEmail } from '../sync/api-client.js'
import type {
  AiBatch,
  AiCategoryValues,
  AiChange,
  AiExpenseValues,
  AiReceiptValues,
  AiUndoResult,
} from '../sync/ai-api.js'
import { useSync } from '../sync/SyncContext.js'
import { installFakeSyncServer, type FakeSyncServer } from '../sync/test-sync-server.js'
import { renderWithProviders, setupTestDb } from '../test-utils.js'

const EVERY_SYNC_PATH = ['/auth/refresh', '/sync/push', '/sync/pull']
const OFF = { error: 'The AI connection is not set up on this server', code: 'ai_off' }

const batch = (changes: Partial<AiBatch> = {}): AiBatch => ({
  id: 'batch-1',
  app: 'Example AI',
  summary: 'Add December',
  created_at: '2026-12-23T06:00:00.000Z',
  undone_at: null,
  changes: 3,
  not_undone: 3,
  can_undo: true,
  ...changes,
})

const undoneBatch = (changes: Partial<AiBatch> = {}): AiBatch =>
  batch({ undone_at: '2026-12-23T07:00:00.000Z', not_undone: 0, can_undo: false, ...changes })

const waitingBatch = (changes: Partial<AiBatch> = {}): AiBatch =>
  batch({ changes: 0, not_undone: 0, waiting_receipts: 3, ...changes })

const stoppedBatch = (): AiBatch => undoneBatch({ changes: 0, waiting_receipts: 0 })

const allKeptBatch = (): AiBatch =>
  undoneBatch({ not_undone: 3, can_undo: true, waiting_receipts: 0 })

const tea = (changes: Partial<AiExpenseValues> = {}): AiExpenseValues => ({
  date: '2026-12-10',
  amount: '4.50',
  currency: 'USD',
  description: 'Corner Cafe tea',
  category_id: 'category-1',
  category: 'Food',
  panel_id: 'panel-1',
  panel: 'Daily',
  route: 'personal',
  tags: ['work'],
  receipts: [],
  ...changes,
})

const RECORD = { id: 'expense-1', version: null, undone: false }

const changed = (after: Partial<AiExpenseValues>, before: Partial<AiExpenseValues> = {}) =>
  ({
    ...RECORD,
    type: 'expense',
    kind: 'changed',
    before: tea(before),
    after: tea({ ...before, ...after }),
  }) satisfies AiChange

const added = (values: Partial<AiExpenseValues> = {}): AiChange => ({
  ...RECORD,
  type: 'expense',
  kind: 'added',
  before: null,
  after: tea(values),
})

const deleted = (values: Partial<AiExpenseValues> = {}): AiChange => ({
  ...RECORD,
  type: 'expense',
  kind: 'deleted',
  before: tea(values),
  after: null,
})

const addedCategory = (values: Partial<AiCategoryValues> = {}): AiChange => ({
  ...RECORD,
  type: 'category',
  kind: 'added',
  before: null,
  after: { name: 'Tea', color: '#60a5fa', route: 'business', ...values },
})

const receipt = (changes: Partial<AiReceiptValues> = {}): AiReceiptValues => ({
  expense_id: 'expense-1',
  expense: 'Green tea',
  vendor: 'Corner Cafe',
  date: '2026-12-10',
  total: '4.50',
  currency: 'USD',
  ...changes,
})

const IN_TRAY = { expense_id: null, expense: null }

const addedReceipt = (values: Partial<AiReceiptValues> = {}): AiChange => ({
  ...RECORD,
  type: 'receipt',
  kind: 'added',
  before: null,
  after: receipt(values),
})

const removedReceipt = (values: Partial<AiReceiptValues> = {}): AiChange => ({
  ...RECORD,
  type: 'receipt',
  kind: 'deleted',
  before: receipt(values),
  after: null,
})

const changedReceipt = (
  after: Partial<AiReceiptValues>,
  before: Partial<AiReceiptValues> = {},
): AiChange => ({
  ...RECORD,
  type: 'receipt',
  kind: 'changed',
  before: receipt(before),
  after: receipt({ ...before, ...after }),
})

type Answer = (cursor: string | null) => Response | Promise<Response>

interface FakeAiServer {
  list: Answer
  open: Answer
  undo: Answer
  requests: string[]
  sync: FakeSyncServer
}

const json =
  (body: unknown, status = 200): Answer =>
  () =>
    new Response(JSON.stringify(body), { status })

const listing = (...batches: AiBatch[]): Answer => json({ batches, next_cursor: null })

const opened = (shown: AiBatch, ...changes: AiChange[]): Answer =>
  json({ batch: shown, changes, next_cursor: null })

const undoResult = (result: Partial<AiUndoResult> = {}): Answer =>
  json({ undone: 3, kept: [], receipts_erased: 0, later_charges: 0, ...result })

const offline: Answer = () => Promise.reject(new TypeError('Failed to fetch'))
const broken = json({ error: 'Something went wrong' }, 500)

function held(): { answer: Answer; release: (answer: Answer) => Promise<void> } {
  let resolve: (response: Response) => void = () => {}
  const promise = new Promise<Response>((done) => {
    resolve = done
  })
  return {
    answer: () => promise,
    release: async (answer) => {
      const response = await answer(null)
      await act(async () => resolve(response))
    },
  }
}

let server: FakeAiServer

function installServer(): FakeAiServer {
  const sync = installFakeSyncServer()
  const syncFetch = vi.mocked(globalThis.fetch).getMockImplementation()!
  const fake: FakeAiServer = {
    list: listing(batch()),
    open: opened(batch(), added()),
    undo: undoResult(),
    requests: [],
    sync,
  }
  vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => {
    const { pathname, searchParams } = new URL(String(input))
    if (!pathname.startsWith('/ai/activity') || sync.rejectedPaths.includes(pathname)) {
      return syncFetch(input, init)
    }
    fake.requests.push(`${init?.method ?? 'GET'} ${pathname}`)
    const cursor = searchParams.get('cursor')
    if (pathname === '/ai/activity') return fake.list(cursor)
    return pathname.endsWith('/undo') ? fake.undo(cursor) : fake.open(cursor)
  })
  return fake
}

const undoRequests = (): string[] => server.requests.filter((request) => request.startsWith('POST'))

function SyncProbe(): ReactNode {
  return <p>sync {useSync().status}</p>
}

function renderScreen(): void {
  renderWithProviders(
    <>
      <AiActivity />
      <SyncProbe />
    </>,
    '/settings/ai-activity',
  )
}

function signIn(email = 'a@example.com'): void {
  storeToken('test-token')
  storeUserEmail(email)
}

const settled = (): Promise<void> => act(() => new Promise((done) => setTimeout(done, 0)))

const comeBackToThePage = (): void => {
  fireEvent(document, new Event('visibilitychange'))
}

const press = (name: string, within_: HTMLElement = document.body): void => {
  fireEvent.click(within(within_).getByRole('button', { name }))
}

async function openChanges(name = '3 changes'): Promise<HTMLElement> {
  fireEvent.click(await screen.findByRole('button', { name }))
  return screen.findByRole('list', { name: 'Changes' })
}

async function showChange(change: AiChange): Promise<HTMLElement> {
  server.open = opened(batch(), change)
  renderScreen()
  return within(await openChanges()).getByRole('listitem')
}

async function askToUndo(): Promise<HTMLElement> {
  fireEvent.click(await screen.findByRole('button', { name: 'Undo' }))
  return screen.getByRole('dialog')
}

async function confirmUndo(): Promise<void> {
  press('Undo', await askToUndo())
}

async function askToStopWaiting(): Promise<HTMLElement> {
  fireEvent.click(await screen.findByRole('button', { name: 'Stop waiting' }))
  return screen.getByRole('dialog')
}

async function confirmStopWaiting(): Promise<void> {
  press('Stop waiting', await askToStopWaiting())
}

const fieldValue = (row: HTMLElement, name: string): string | null | undefined =>
  within(row).getByText(name).nextElementSibling?.textContent

const dialogPrototype = HTMLDialogElement.prototype

beforeEach(async () => {
  dialogPrototype.showModal = function (this: HTMLDialogElement) {
    this.open = true
  }
  dialogPrototype.close = function (this: HTMLDialogElement) {
    this.open = false
  }
  localStorage.clear()
  await setupTestDb()
  server = installServer()
  signIn()
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  Reflect.deleteProperty(dialogPrototype, 'showModal')
  Reflect.deleteProperty(dialogPrototype, 'close')
})

describe('AiActivity availability', () => {
  it('leads back to Settings', () => {
    // #when
    renderScreen()

    // #then
    expect(screen.getByRole('link', { name: '← Settings' })).toHaveAttribute('href', '/settings')
  })

  it.each([
    ['signed out', () => (clearToken(), clearUserEmail())],
    ['this device’s sign-in was rejected earlier', () => clearToken()],
  ])('asks to sign in when %s', async (_name, prepare) => {
    // #given
    prepare()

    // #when
    renderScreen()
    await settled()

    // #then
    expect(screen.getByText('AI activity isn’t available until you sign in.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Sign in' })).toHaveAttribute('href', '/auth/login')
    expect(server.requests).toEqual([])
  })

  it('says when the server has no AI connection', async () => {
    // #given
    server.list = json(OFF, 404)

    // #when
    renderScreen()

    // #then
    expect(
      await screen.findByText('AI activity isn’t available on this server.'),
    ).toBeInTheDocument()
  })

  it.each([
    ['coming back to the page', () => comeBackToThePage()],
    ['coming back online', () => fireEvent(window, new Event('online'))],
  ])('shows the list on %s once the server has the AI connection', async (_name, comeBack) => {
    // #given
    server.list = json(OFF, 404)
    renderScreen()
    await screen.findByText('AI activity isn’t available on this server.')
    server.list = listing(batch())

    // #when
    comeBack()

    // #then
    expect(await screen.findByText('Add December')).toBeInTheDocument()
  })

  it('asks to sign in once the server rejects the sign-in', async () => {
    // #given
    server.sync.rejectedPaths = ['/ai/activity', ...EVERY_SYNC_PATH]

    // #when
    renderScreen()

    // #then
    expect(
      await screen.findByText('AI activity isn’t available until you sign in.'),
    ).toBeInTheDocument()
  })

  it.each([
    [
      'offline',
      offline,
      'Couldn’t load AI activity. Check your internet connection, then try again.',
    ],
    ['a server error', broken, 'Couldn’t load AI activity. Try again.'],
    [
      'a rejected sign-in that sync still accepts',
      json({ error: 'Invalid or expired token' }, 401),
      'Couldn’t load AI activity. This device’s sign-in wasn’t accepted. Try again, or sign in again.',
    ],
  ])('says what to do when the first load meets %s', async (_name, answer, message) => {
    // #given
    server.list = answer

    // #when
    renderScreen()

    // #then
    expect(await screen.findByRole('alert')).toHaveTextContent(message)
  })

  it('loads when tried again', async () => {
    // #given
    server.list = offline
    renderScreen()
    await screen.findByRole('alert')
    server.list = listing(batch())

    // #when
    press('Try again')

    // #then
    expect(await screen.findByText('Add December')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('drops an answer meant for an earlier account', async () => {
    // #given
    const request = held()
    server.list = request.answer
    renderScreen()
    await settled()
    storeUserEmail('b@example.com')
    server.list = listing(batch({ id: 'batch-b', summary: 'Add November' }))

    // #when
    await request.release(listing(batch()))

    // #then
    expect(await screen.findByText('Add November')).toBeInTheDocument()
    expect(screen.queryByText('Add December')).toBeNull()
  })
})

describe('AiActivity list', () => {
  it('shows each batch’s app, summary and number of changes, newest first', async () => {
    // #given
    server.list = listing(
      batch({ id: 'batch-2', app: 'Other AI', summary: 'Fix a price', changes: 1, not_undone: 1 }),
      batch(),
    )

    // #when
    renderScreen()
    const [first, second] = await screen.findAllByRole('listitem')

    // #then
    expect(within(first).getByRole('heading', { name: 'Fix a price' })).toBeInTheDocument()
    expect(within(first).getByText('Other AI')).toBeInTheDocument()
    expect(within(first).getByRole('button', { name: '1 change' })).toBeInTheDocument()
    expect(within(second).getByRole('heading', { name: 'Add December' })).toBeInTheDocument()
    expect(within(second).getByRole('button', { name: '3 changes' })).toBeInTheDocument()
  })

  it('shows when each batch was made', async () => {
    // #given
    const made = new Date(2026, 11, 23, 6, 5).toISOString()
    server.list = listing(batch({ created_at: made }))

    // #when
    renderScreen()

    // #then
    expect(await screen.findByText(/Dec 23, 6:05/)).toBeInTheDocument()
  })

  it('shows an app’s name and summary as text of their own', async () => {
    // #given
    server.list = listing(batch({ app: '<b>AI</b>', summary: '<img src=x> \u202Eabc' }))

    // #when
    renderScreen()

    // #then
    expect((await screen.findByText('<b>AI</b>')).tagName).toBe('BDI')
    expect(screen.getByText('<img src=x> \u202Eabc').tagName).toBe('BDI')
  })

  it('says when an AI has changed nothing yet', async () => {
    // #given
    server.list = listing()

    // #when
    renderScreen()

    // #then
    expect(await screen.findByText(/^Nothing here yet\./)).toBeInTheDocument()
  })

  it('says when a batch was undone and how many changes the server kept', async () => {
    // #given
    server.list = listing(undoneBatch({ not_undone: 2, can_undo: true }))

    // #when
    renderScreen()

    // #then
    expect(await screen.findByText(/^Undone Dec 23.* 2 changes were kept$/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Undo the rest' })).toBeInTheDocument()
  })

  it('offers no undo when everything was undone', async () => {
    // #given
    server.list = listing(undoneBatch())

    // #when
    renderScreen()

    // #then
    expect(await screen.findByText(/^Undone Dec 23/)).not.toHaveTextContent('kept')
    expect(screen.queryByRole('button', { name: /^Undo/ })).toBeNull()
  })

  it('says why an old batch can’t be undone', async () => {
    // #given
    server.list = listing(batch({ can_undo: false }))

    // #when
    renderScreen()

    // #then
    expect(
      await screen.findByText('This is over 90 days old, so it can’t be undone.'),
    ).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
  })

  it.each([
    [3, 'Waiting for 3 receipts', 'Add receipts'],
    [1, 'Waiting for 1 receipt', 'Add receipt'],
  ])('says that a batch waits for %i, and leads to adding them', async (count, text, link) => {
    // #given
    server.list = listing(batch({ waiting_receipts: count }))

    // #when
    renderScreen()

    // #then
    expect(await screen.findByText(text)).toBeInTheDocument()
    const toPage = screen.getByRole('link', { name: link })
    expect(toPage).toHaveAttribute('href', '/receipts/from-ai/batch-1')
    expect(toPage).toHaveAccessibleDescription('Add December')
  })

  it.each([
    ['a batch waits for none', { waiting_receipts: 0 }],
    ['an older server doesn’t say', {}],
  ])('says nothing about waiting when %s', async (_name, waiting) => {
    // #given
    server.list = listing(batch(waiting))

    // #when
    renderScreen()
    await screen.findByText('Add December')

    // #then
    expect(screen.queryByText(/Waiting/)).toBeNull()
    expect(screen.queryByRole('link', { name: /^Add receipt/ })).toBeNull()
  })

  it('offers nothing to open on a batch that only waits for receipts', async () => {
    // #given
    server.list = listing(waitingBatch({ waiting_receipts: 2 }))

    // #when
    renderScreen()

    // #then
    const row = await screen.findByRole('listitem')
    expect(within(row).getByText('Waiting for 2 receipts')).toBeInTheDocument()
    expect(within(row).getAllByRole('button')).toHaveLength(1)
    expect(within(row).getByRole('button')).toHaveTextContent('Stop waiting')
    expect(row).not.toHaveTextContent(/change/)
  })

  it.each([
    ['was stopped', { undone_at: '2026-12-23T07:00:00.000Z' }, /^Stopped waiting Dec 23/],
    ['ran out', {}, 'No longer waiting for receipts.'],
  ])('says so when the waiting of such a batch %s', async (_name, changes, text) => {
    // #given
    server.list = listing(waitingBatch({ waiting_receipts: 0, can_undo: false, ...changes }))

    // #when
    renderScreen()

    // #then
    expect(await screen.findByText(text)).toBeInTheDocument()
    expect(screen.getByRole('listitem')).not.toHaveTextContent(/change|undone/i)
  })

  it('says why an old batch that only waits can’t be undone', async () => {
    // #given
    server.list = listing(waitingBatch({ can_undo: false }))

    // #when
    renderScreen()

    // #then
    expect(
      await screen.findByText('This is over 90 days old, so it can’t be undone.'),
    ).toBeInTheDocument()
  })

  it('adds the next page and moves focus to its first batch', async () => {
    // #given
    server.list = (cursor) =>
      cursor === '2026|batch-1'
        ? listing(batch({ id: 'batch-0', summary: 'Add November' }))(cursor)
        : json({ batches: [batch()], next_cursor: '2026|batch-1' })(cursor)
    renderScreen()
    await screen.findByText('Add December')

    // #when
    press('Show more')

    // #then
    const next = await screen.findByText('Add November')
    expect(screen.getByText('Add December')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull()
    expect(next.closest('li')).toHaveFocus()
  })

  it('leaves focus alone when the list got shorter while the next page was loading', async () => {
    // #given
    let answerMore = (): void => {}
    const more = new Promise<void>((resolve) => (answerMore = resolve))
    const others = [batch(), batch({ id: 'batch-0', summary: 'Add November' })]
    server.list = async (cursor) => {
      if (!cursor) return json({ batches: others, next_cursor: 'next' })(cursor)
      await more
      return listing(batch({ id: 'batch-7', summary: 'Add October' }))(cursor)
    }
    renderScreen()
    await screen.findByText('Add December')
    press('Show more')
    const newest = batch({ id: 'batch-9', summary: 'Fix a price' })
    server.list = json({ batches: [newest], next_cursor: 'next' })
    comeBackToThePage()
    await waitFor(() => expect(screen.queryByText('Add December')).toBeNull())

    // #when
    answerMore()
    await screen.findByText('Add October')

    // #then
    expect(screen.getByText('Fix a price').closest('li')).not.toHaveFocus()
  })

  it('keeps the list when the next page fails', async () => {
    // #given
    server.list = (cursor) =>
      cursor ? offline(cursor) : json({ batches: [batch()], next_cursor: 'next' })(cursor)
    renderScreen()
    await screen.findByText('Add December')

    // #when
    press('Show more')

    // #then
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Couldn’t load more. Check your internet connection, then try again.',
    )
    expect(screen.getByText('Add December')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Show more' })).toBeEnabled()
  })

  it('shows new batches on coming back to the page, and keeps earlier pages', async () => {
    // #given
    const newest = batch({ id: 'batch-2', summary: 'Fix a price' })
    server.list = (cursor) =>
      cursor
        ? listing(batch({ id: 'batch-0', summary: 'Add November' }))(cursor)
        : json({ batches: [batch()], next_cursor: 'next' })(cursor)
    renderScreen()
    await screen.findByText('Add December')
    press('Show more')
    await screen.findByText('Add November')
    server.list = json({ batches: [newest, batch()], next_cursor: 'next' })

    // #when
    comeBackToThePage()
    await screen.findByText('Fix a price')

    // #then
    const summaries = screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)
    expect(summaries).toEqual(['Fix a price', 'Add December', 'Add November'])
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull()
  })

  it('keeps the list when loading it again fails', async () => {
    // #given
    renderScreen()
    await screen.findByText('Add December')
    server.list = offline

    // #when
    comeBackToThePage()
    await settled()

    // #then
    expect(screen.getByText('Add December')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('AiActivity changes', () => {
  it('opens and closes a batch', async () => {
    // #given
    renderScreen()
    const toggle = await screen.findByRole('button', { name: '3 changes' })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')

    // #when
    fireEvent.click(toggle)

    // #then
    expect(await screen.findByRole('list', { name: 'Changes' })).toBeInTheDocument()
    expect(toggle).toHaveAttribute('aria-expanded', 'true')

    // #when
    fireEvent.click(toggle)

    // #then
    expect(screen.queryByRole('list', { name: 'Changes' })).toBeNull()
  })

  it('shows an added expense in full', async () => {
    // #when
    const row = await showChange(added({ receipts: ['receipt-1', 'receipt-2'] }))

    // #then
    expect(row).toHaveTextContent(/^Added expense Corner Cafe tea/)
    expect(row).toHaveTextContent('$4.50')
    expect(row).toHaveTextContent('Dec 10, 2026 · Personal · Food · Daily · +work · 2 receipts')
    expect(row).not.toHaveTextContent('receipt-1')
  })

  it('shows a deleted expense', async () => {
    // #when
    const row = await showChange(deleted({ tags: [], receipts: ['receipt-1'] }))

    // #then
    expect(row).toHaveTextContent(/^Deleted expense Corner Cafe tea/)
    expect(row).toHaveTextContent(/Daily · 1 receipt$/)
  })

  it('shows an added category', async () => {
    // #when
    const row = await showChange(addedCategory())

    // #then
    expect(row).toHaveTextContent(/^Added category Tea\s*Business$/)
  })

  it('calls an expense without a description “expense”', async () => {
    // #when
    const row = await showChange(added({ description: null }))

    // #then
    expect(row).toHaveTextContent(/^Added expense\s*\$4\.50/)
  })

  it('shows only the fields that differ, with their values before and after', async () => {
    // #when
    const row = await showChange(changed({ amount: '1250.00', date: '2026-12-11' }))

    // #then
    expect(row).toHaveTextContent(/^Changed expense Corner Cafe tea/)
    expect(within(row).getAllByRole('term')).toHaveLength(2)
    expect(fieldValue(row, 'Amount')).toBe('from $4.50 → to $1,250.00')
    expect(fieldValue(row, 'Date')).toBe('from Dec 10, 2026 → to Dec 11, 2026')
  })

  it('leaves the arrow out for a screen reader, which hears “from” and “to”', async () => {
    // #when
    const row = await showChange(changed({ amount: '5.00' }))

    // #then
    expect(within(row).getByText('→')).toHaveAttribute('aria-hidden', 'true')
    expect(within(row).getByText('from')).toHaveClass('sr-only')
    expect(within(row).getByText('to')).toHaveClass('sr-only')
  })

  it.each([
    ['Amount', { currency: 'EUR' }, 'from $4.50 → to €4.50'],
    ['Amount', { amount: '4.60', currency: 'JPY' }, 'from $4.50 → to ¥5'],
    ['Description', { description: null }, 'from Corner Cafe tea → to none'],
    ['Category', { category_id: 'category-2', category: 'Health' }, 'from Food → to Health'],
    ['Panel', { panel_id: 'panel-2', panel: 'Weekly' }, 'from Daily → to Weekly'],
    ['Tags', { tags: ['work', 'trip'] }, 'from +work → to +work +trip'],
    ['Tags', { tags: [] }, 'from +work → to none'],
    ['Receipts', { receipts: ['receipt-1'] }, 'from none → to 1 receipt'],
  ])('shows a changed %s (%o)', async (name, after, expected) => {
    // #when
    const row = await showChange(changed(after))

    // #then
    expect(within(row).getAllByRole('term')).toHaveLength(1)
    expect(fieldValue(row, name)).toBe(expected)
  })

  it.each([
    ['its date and amount', { description: 'Green tea' }, 'Dec 10, 2026 · $4.50'],
    ['its date when the amount changed', { amount: '5.00' }, 'Dec 10, 2026'],
    ['its date when the currency changed', { currency: 'EUR' }, 'Dec 10, 2026'],
    ['its amount when the date changed', { date: '2026-12-11' }, '$4.50'],
  ])('tells a changed expense apart by %s', async (_name, after, line) => {
    // #when
    const row = await showChange(changed(after))

    // #then
    expect(within(row).getByText(line)).toBeInTheDocument()
  })

  it('shows decimals when two amounts would look the same', async () => {
    // #when
    const row = await showChange(
      changed({ amount: '1250.20' }, { amount: '1250.10', currency: 'JPY' }),
    )

    // #then
    expect(fieldValue(row, 'Amount')).toBe('from 1250.10 JPY → to 1250.20 JPY')
  })

  it('names the route when an expense moves to a category and panel of the same name', async () => {
    // #when
    const row = await showChange(
      changed({ category_id: 'category-2', panel_id: 'panel-2', route: 'business' }),
    )

    // #then
    expect(fieldValue(row, 'Category')).toBe('from Food (Personal) → to Food (Business)')
    expect(fieldValue(row, 'Panel')).toBe('from Daily (Personal) → to Daily (Business)')
  })

  it('says when a panel of the same name in the same route is another one', async () => {
    // #when
    const row = await showChange(changed({ panel_id: 'panel-2' }))

    // #then
    expect(fieldValue(row, 'Panel')).toBe('from Daily → to Daily (a different one)')
  })

  it('says when one receipt took the place of another', async () => {
    // #when
    const row = await showChange(changed({ receipts: ['receipt-2'] }, { receipts: ['receipt-1'] }))

    // #then
    expect(fieldValue(row, 'Receipts')).toBe('from 1 receipt → to 1 receipt (not the same)')
  })

  it('shows the day a series moved to', async () => {
    // #when
    const row = await showChange(
      changed({ repeats_on_day: 23 }, { repeats_on_day: 3, last_charge: null }),
    )

    // #then
    expect(fieldValue(row, 'Repeats on')).toBe('from day 3 → to day 23')
    expect(within(row).queryByText('Last charge')).toBeNull()
  })

  it('shows the last charge of a series that was stopped', async () => {
    // #when
    const row = await showChange(
      changed({ last_charge: '2026-12-10' }, { repeats_on_day: 10, last_charge: null }),
    )

    // #then
    expect(fieldValue(row, 'Last charge')).toBe('from none → to Dec 10, 2026')
    expect(within(row).queryByText('Repeats on')).toBeNull()
  })

  it('shows text of an expense as text of its own', async () => {
    // #when
    const row = await showChange(
      changed({ description: '<i>x</i>', category_id: 'category-2', category: '<b>y</b>' }),
    )

    // #then
    for (const text of within(row).getAllByText(/<i>x<\/i>|<b>y<\/b>|Corner Cafe tea|Food/)) {
      expect(text.tagName).toBe('BDI')
    }
  })

  it('shows an added receipt with its vendor, total, date and expense', async () => {
    // #when
    const row = await showChange(addedReceipt())

    // #then
    expect(row).toHaveTextContent(
      /^Added receipt Corner Cafe\s*\$4\.50\s*Dec 10, 2026 · On expense Green tea$/,
    )
  })

  it('shows a removed receipt with the expense it was on', async () => {
    // #when
    const row = await showChange(removedReceipt())

    // #then
    expect(row).toHaveTextContent(
      /^Removed receipt Corner Cafe\s*\$4\.50\s*Dec 10, 2026 · From expense Green tea$/,
    )
  })

  it.each([
    ['added to the tray', addedReceipt(IN_TRAY), 'In Receipts to review'],
    ['removed from the tray', removedReceipt(IN_TRAY), 'From Receipts to review'],
    [
      'added to an expense without a description',
      addedReceipt({ expense: null }),
      'On an expense without a description',
    ],
    [
      'removed from an expense without a description',
      removedReceipt({ expense: null }),
      'From an expense without a description',
    ],
  ])('says where a receipt is or was when it was %s', async (_name, change, place) => {
    // #when
    const row = await showChange(change)

    // #then
    expect(row).toHaveTextContent(`Dec 10, 2026 · ${place}`)
  })

  it.each([
    [
      'linked to an expense',
      changedReceipt({ expense_id: 'expense-1', expense: 'Green tea' }, IN_TRAY),
      'from Receipts to review → to expense Green tea',
    ],
    [
      'moved to another expense',
      changedReceipt({ expense_id: 'expense-2', expense: 'Bread' }),
      'from expense Green tea → to expense Bread',
    ],
    [
      'moved to another expense of the same name',
      changedReceipt({ expense_id: 'expense-2' }),
      'from expense Green tea → to expense Green tea (a different one)',
    ],
    [
      'moved to an expense without a description',
      changedReceipt({ expense_id: 'expense-2', expense: null }),
      'from expense Green tea → to an expense without a description',
    ],
    [
      'moved to an expense called like the tray',
      changedReceipt({ expense_id: 'expense-1', expense: 'Receipts to review' }, IN_TRAY),
      'from Receipts to review → to expense Receipts to review',
    ],
    [
      'moved to an expense called like one without a description',
      changedReceipt({ expense_id: 'expense-2', expense: 'an expense without a description' }),
      'from expense Green tea → to expense an expense without a description',
    ],
    [
      'moved to the tray',
      changedReceipt(IN_TRAY),
      'from expense Green tea → to Receipts to review',
    ],
  ])('shows a receipt that was %s', async (_name, change, where) => {
    // #when
    const row = await showChange(change)

    // #then
    expect(row).toHaveTextContent(/^Moved receipt Corner Cafe\s*Dec 10, 2026 · \$4\.50/)
    expect(within(row).getAllByRole('term')).toHaveLength(1)
    expect(fieldValue(row, 'Where')).toBe(where)
  })

  it.each([
    ['Vendor', { vendor: 'Corner Shop' }, {}, 'from Corner Cafe → to Corner Shop'],
    ['Vendor', { vendor: 'Corner Shop' }, { vendor: null }, 'from none → to Corner Shop'],
    ['Date', { date: '2026-12-11' }, {}, 'from Dec 10, 2026 → to Dec 11, 2026'],
    ['Date', { date: '2026-12-11' }, { date: null }, 'from none → to Dec 11, 2026'],
    ['Total', { total: '5.00' }, {}, 'from $4.50 → to $5.00'],
    ['Total', { total: '5.00' }, { total: null }, 'from none → to $5.00'],
    ['Total', { currency: 'EUR' }, { currency: null }, 'from 4.50 → to €4.50'],
    ['Currency', { currency: 'EUR' }, { total: null, currency: null }, 'from none → to EUR'],
  ])('shows a receipt’s changed %s (%o, %o)', async (name, after, before, expected) => {
    // #when
    const row = await showChange(changedReceipt(after, before))

    // #then
    expect(row).toHaveTextContent(/^Changed receipt Corner/)
    expect(row).toHaveTextContent('On expense Green tea')
    expect(within(row).getAllByRole('term')).toHaveLength(1)
    expect(fieldValue(row, name)).toBe(expected)
  })

  it('shows a receipt that was linked and got its details at once', async () => {
    // #given
    const unread = { ...IN_TRAY, vendor: null, date: null, total: null, currency: null }

    // #when
    const row = await showChange(changedReceipt(receipt(), unread))

    // #then
    const fields = within(row).getAllByRole('term')
    expect(row).toHaveTextContent(/^Moved receipt Corner Cafe/)
    expect(fields.map((field) => field.textContent)).toEqual(['Where', 'Vendor', 'Date', 'Total'])
  })

  it('shows a receipt that nothing is known about', async () => {
    // #when
    const row = await showChange(
      addedReceipt({ vendor: null, date: null, total: null, currency: null }),
    )

    // #then
    expect(row).toHaveTextContent(/^Added receipt\s*On expense Green tea$/)
  })

  it('shows a receipt’s vendor and expense as text of their own', async () => {
    // #when
    const row = await showChange(
      changedReceipt({ vendor: '<i>x</i>', expense_id: 'expense-2', expense: '<b>y</b>' }),
    )

    // #then
    const texts = within(row).getAllByText(/<i>x<\/i>|<b>y<\/b>|Corner Cafe|Green tea/)
    expect(texts.map((text) => text.tagName)).toEqual(Array(5).fill('BDI'))
  })

  it('marks what was undone and what was kept', async () => {
    // #given
    const partly = undoneBatch({ not_undone: 1, can_undo: true })
    server.list = listing(partly)
    server.open = opened(partly, { ...added(), undone: true }, added({ description: 'Bread' }))

    // #when
    renderScreen()
    const [first, second] = within(await openChanges()).getAllByRole('listitem')

    // #then
    expect(within(first).getByText('Undone')).toBeInTheDocument()
    expect(within(second).getByText('Kept')).toBeInTheDocument()
  })

  it('adds older changes below, also when an expense is there twice', async () => {
    // #given
    server.open = (cursor) =>
      cursor === '50'
        ? opened(batch(), changed({ amount: '6.00' }))(cursor)
        : json({ batch: batch(), changes: [added()], next_cursor: '50' })(cursor)
    renderScreen()
    const list = await openChanges()

    // #when
    press('Show older changes')

    // #then
    await waitFor(() => expect(within(list).getAllByRole('listitem')).toHaveLength(2))
    expect(within(list).getAllByRole('listitem')[1]).toHaveFocus()
    expect(screen.queryByRole('button', { name: 'Show older changes' })).toBeNull()
  })

  it('can try again when the changes don’t load', async () => {
    // #given
    server.open = broken
    renderScreen()
    press('3 changes', await screen.findByRole('listitem'))
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Couldn’t load the changes. Try again.',
    )
    server.open = opened(batch(), added())

    // #when
    press('Try again')

    // #then
    expect(await screen.findByRole('list', { name: 'Changes' })).toBeInTheDocument()
  })

  it('says when the server no longer has the batch', async () => {
    // #given
    server.open = json({ error: 'No batch has this ID' }, 404)
    renderScreen()

    // #when
    fireEvent.click(await screen.findByRole('button', { name: '3 changes' }))

    // #then
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The server no longer has this batch.',
    )
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
  })
})

describe('AiActivity undo', () => {
  const partlyUndone = (): void => {
    const after = undoneBatch({ not_undone: 1, can_undo: true })
    server.open = opened(after, added())
    server.undo = undoResult({
      undone: 2,
      kept: [
        {
          type: 'expense',
          id: 'expense-1',
          name: 'Corner Cafe tea',
          reason: 'It was changed later',
        },
      ],
    })
  }

  it('asks first, naming the app and the number of changes', async () => {
    // #given
    renderScreen()

    // #when
    const dialog = await askToUndo()

    // #then
    expect(dialog).toHaveTextContent('Undo 3 changes by Example AI?')
    expect(within(dialog).getByText('Example AI').tagName).toBe('BDI')
    expect(dialog).not.toHaveTextContent('Newer batches')
    expect(undoRequests()).toEqual([])
  })

  it('leaves the batch alone when canceled', async () => {
    // #given
    renderScreen()

    // #when
    press('Cancel', await askToUndo())

    // #then
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(undoRequests()).toEqual([])
  })

  it.each([
    [2, 'Undo the 2 changes by Example AI that were kept?'],
    [1, 'Undo the 1 change by Example AI that was kept?'],
  ])('asks about what is left of a batch that was partly undone (%i)', async (left, question) => {
    // #given
    server.list = listing(undoneBatch({ not_undone: left, can_undo: true }))
    renderScreen()

    // #when
    fireEvent.click(await screen.findByRole('button', { name: 'Undo the rest' }))

    // #then
    expect(screen.getByRole('dialog')).toHaveTextContent(question)
  })

  it.each([
    ['can still be undone', batch({ id: 'batch-2' }), true],
    ['was already undone', undoneBatch({ id: 'batch-2' }), false],
    ['only waits for receipts', waitingBatch({ id: 'batch-2' }), false],
  ])(
    'advises on the order when undoing an older batch while a newer one %s',
    async (_name, newer, advises) => {
      // #given
      server.list = listing(newer, batch())
      renderScreen()
      const rows = await screen.findAllByRole('listitem')

      // #when
      press('Undo', rows[1])

      // #then
      const advice = 'Newer batches are best undone first, because changes they made are kept.'
      expect(screen.queryByText(advice) !== null).toBe(advises)
    },
  )

  it('undoes, syncs, and says so', async () => {
    // #given
    server.open = opened(undoneBatch())
    renderScreen()
    await screen.findByText('sync synced')
    const pulls = server.sync.pullCursors.length

    // #when
    await confirmUndo()

    // #then
    expect(await screen.findByText('3 changes undone.')).toHaveFocus()
    expect(await screen.findByText('This device is up to date.')).toBeInTheDocument()
    expect(await screen.findByText(/^Undone Dec 23/)).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
    expect(undoRequests()).toEqual(['POST /ai/activity/batch-1/undo'])
    expect(server.sync.pullCursors.length).toBeGreaterThan(pulls)
  })

  it('lists what was kept, with the reason', async () => {
    // #given
    partlyUndone()
    renderScreen()

    // #when
    await confirmUndo()

    // #then
    const kept = await screen.findByRole('list', { name: 'Kept' })
    expect(screen.getByText('2 changes undone. This was kept:')).toBeInTheDocument()
    expect(within(kept).getByRole('listitem')).toHaveTextContent(
      /^Corner Cafe tea\s*It was changed later$/,
    )
    expect(within(kept).getByText('Corner Cafe tea').tagName).toBe('BDI')
  })

  it('shows the server’s number of kept changes, not one of its own', async () => {
    // #given
    partlyUndone()
    server.open = opened(undoneBatch({ not_undone: 7, can_undo: true }))
    renderScreen()

    // #when
    await confirmUndo()

    // #then
    expect(await screen.findByText(/7 changes were kept/)).toBeInTheDocument()
  })

  it('says when nothing could be undone', async () => {
    // #given
    server.undo = undoResult({
      undone: 0,
      kept: [{ type: 'category', id: 'category-1', name: 'Tea', reason: 'It has expenses' }],
    })
    renderScreen()

    // #when
    await confirmUndo()

    // #then
    expect(await screen.findByText('Nothing was undone. This was kept:')).toBeInTheDocument()
    expect(screen.getByRole('list', { name: 'Kept' })).toHaveTextContent('Category Tea')
    expect(screen.queryByText('This device is up to date.')).toBeNull()
  })

  it.each([
    ['its vendor', 'Corner Cafe', 'Receipt Corner Cafe'],
    ['no vendor', 'receipt', 'Receipt'],
  ])('lists a kept receipt with %s', async (_name, name, shown) => {
    // #given
    server.undo = undoResult({
      kept: [{ type: 'receipt', id: 'receipt-1', name, reason: 'It was changed later' }],
    })
    renderScreen()

    // #when
    await confirmUndo()

    // #then
    const kept = await screen.findByRole('list', { name: 'Kept' })
    expect(within(kept).getByRole('listitem').textContent).toBe(`${shown}It was changed later`)
    expect(within(kept).getByText('Receipt')).toHaveClass('text-text-secondary')
  })

  it('stops asking for receipts once the server doesn’t have the batch', async () => {
    // #given
    server.list = listing(batch({ waiting_receipts: 2 }))
    server.undo = json({ error: 'No batch has this ID' }, 404)
    renderScreen()
    await screen.findByText('Waiting for 2 receipts')

    // #when
    await confirmUndo()

    // #then
    await screen.findByText(/^The server no longer has this batch/)
    expect(screen.queryByText(/Waiting/)).toBeNull()
  })

  it('says when receipts were already erased', async () => {
    // #given
    server.undo = undoResult({ receipts_erased: 2 })
    renderScreen()

    // #when
    await confirmUndo()

    // #then
    expect(
      await screen.findByText(
        '2 receipts couldn’t be restored. A removed receipt is erased after 30 days.',
      ),
    ).toBeInTheDocument()
  })

  it.each([
    [1, '1 later recurring charge still has values from before this undo.'],
    [2, '2 later recurring charges still have values from before this undo.'],
  ])('says that %i later charges are left as they are', async (later_charges, text) => {
    // #given
    server.undo = undoResult({ later_charges })
    renderScreen()

    // #when
    await confirmUndo()

    // #then
    expect(
      await screen.findByText(`${text} New charges copy the newest one, so check it.`),
    ).toBeInTheDocument()
  })

  it('says nothing about later charges when there are none', async () => {
    // #given
    renderScreen()

    // #when
    await confirmUndo()

    // #then
    expect(await screen.findByText('3 changes undone.')).toBeInTheDocument()
    expect(screen.queryByText(/later recurring/)).toBeNull()
  })

  it('shows the changes as undone when they were open', async () => {
    // #given
    renderScreen()
    await openChanges()
    server.open = opened(undoneBatch(), { ...added(), undone: true })

    // #when
    await confirmUndo()

    // #then
    expect(await screen.findByText('Undone')).toBeInTheDocument()
  })

  it('can’t be sent twice', async () => {
    // #given
    const request = held()
    server.undo = request.answer
    renderScreen()
    const dialog = await askToUndo()
    const confirm = within(dialog).getByRole('button', { name: 'Undo' })

    // #when
    act(() => {
      confirm.click()
      confirm.click()
    })

    // #then
    expect(undoRequests()).toHaveLength(1)
    for (const name of ['Undoing…', 'Cancel', 'Close']) {
      expect(within(dialog).getByRole('button', { name })).toBeDisabled()
    }
  })

  it('can’t be sent again from the list when the browser closes the dialog early', async () => {
    // #given
    const request = held()
    server.undo = request.answer
    renderScreen()
    await confirmUndo()

    // #when
    const dialog = screen.getByRole<HTMLDialogElement>('dialog')
    dialog.close()
    fireEvent(dialog, new Event('close'))

    // #then
    expect(screen.getByRole('button', { name: 'Undo' })).toBeDisabled()

    // #when
    await request.release(undoResult())

    // #then
    expect(await screen.findByText('3 changes undone.')).toBeInTheDocument()
  })

  it('says that the undo is saved when the sync after it fails', async () => {
    // #given
    renderScreen()
    await screen.findByText('sync synced')
    server.open = opened(undoneBatch())
    const dialog = await askToUndo()
    server.sync.onRequest = (path) => {
      if (path.startsWith('/sync')) throw new TypeError('Failed to fetch')
    }

    // #when
    press('Undo', dialog)

    // #then
    expect(
      await screen.findByText('The undo is saved. It reaches this device when it syncs.'),
    ).toBeInTheDocument()

    // #when
    server.sync.onRequest = undefined
    fireEvent(window, new Event('offline'))
    fireEvent(window, new Event('online'))

    // #then
    expect(await screen.findByText('This device is up to date.')).toBeInTheDocument()
  })

  it('sends nothing while offline, and says so', async () => {
    // #given
    renderScreen()
    const dialog = await askToUndo()
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)

    // #when
    press('Undo', dialog)

    // #then
    expect(within(dialog).getByRole('alert')).toHaveTextContent(
      'You’re offline. Connect to the internet, then try again.',
    )
    expect(undoRequests()).toEqual([])
    expect(within(dialog).getByRole('button', { name: 'Undo' })).toBeEnabled()
  })

  it('asks to sign in when undoing finds the sign-in rejected', async () => {
    // #given
    renderScreen()
    await screen.findByText('sync synced')
    const dialog = await askToUndo()
    server.sync.rejectedPaths = ['/ai/activity/batch-1/undo', ...EVERY_SYNC_PATH]

    // #when
    press('Undo', dialog)

    // #then
    expect(
      await screen.findByText('AI activity isn’t available until you sign in.'),
    ).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'AI activity' })).toHaveFocus()
  })

  it('says to sign in or try again when only the undo’s sign-in was rejected', async () => {
    // #given
    server.undo = json({ error: 'Invalid or expired token' }, 401)
    renderScreen()
    const dialog = await askToUndo()

    // #when
    press('Undo', dialog)

    // #then
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Your undo didn’t go through. This device’s sign-in wasn’t accepted. Try again, or sign in again.',
    )
  })

  it('says when the server no longer has the batch', async () => {
    // #given
    server.undo = json({ error: 'No batch has this ID' }, 404)
    renderScreen()

    // #when
    await confirmUndo()

    // #then
    expect(
      await screen.findByText(
        'The server no longer has this batch, so it can’t be undone. You can still change its expenses yourself.',
      ),
    ).toHaveFocus()
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
  })

  it('shows the reason and the batch as it is now when it can’t be undone', async () => {
    // #given
    server.undo = json(
      { error: 'Everything in this batch was already undone', code: 'cannot_undo' },
      409,
    )
    server.open = opened(undoneBatch())
    renderScreen()

    // #when
    await confirmUndo()

    // #then
    expect(
      await screen.findByText('Couldn’t undo. Everything in this batch was already undone.'),
    ).toHaveFocus()
    expect(await screen.findByText(/^Undone Dec 23/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
  })

  it('adds no second period to a reason that ends with one', async () => {
    // #given
    server.undo = json({ error: 'This batch is busy.', code: 'cannot_undo' }, 409)
    renderScreen()

    // #when
    await confirmUndo()

    // #then
    expect(await screen.findByText('Couldn’t undo. This batch is busy.')).toBeInTheDocument()
  })

  it('takes the question away when the batch was undone elsewhere', async () => {
    // #given
    renderScreen()
    await askToUndo()
    server.list = listing(undoneBatch())

    // #when
    comeBackToThePage()

    // #then
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(screen.getByText(/^Undone Dec 23/)).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Add December' })).toHaveFocus()
  })

  it('keeps the question open while its own undo is under way', async () => {
    // #given
    const request = held()
    server.undo = request.answer
    renderScreen()
    await confirmUndo()
    server.list = listing(undoneBatch())

    // #when
    comeBackToThePage()
    await screen.findByText(/^Undone Dec 23/)

    // #then
    expect(screen.getByRole('dialog')).toBeInTheDocument()

    // #when
    await request.release(undoResult())

    // #then
    expect(await screen.findByText('3 changes undone.')).toHaveFocus()
  })

  it('shows a rejected sign-in on the batch when the browser closed the dialog early', async () => {
    // #given
    const request = held()
    server.undo = request.answer
    renderScreen()
    await confirmUndo()
    const dialog = screen.getByRole<HTMLDialogElement>('dialog')
    dialog.close()
    fireEvent(dialog, new Event('close'))

    // #when
    await request.release(json({ error: 'Invalid or expired token' }, 401))

    // #then
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Your undo didn’t go through. This device’s sign-in wasn’t accepted. Try again, or sign in again.',
    )
  })

  it.each([
    ['before', true],
    ['after', false],
  ])(
    'shows only that the batch was undone elsewhere when that arrives %s the rejected sign-in',
    async (_name, isListFirst) => {
      // #given
      const request = held()
      server.undo = request.answer
      renderScreen()
      await confirmUndo()
      const dialog = screen.getByRole<HTMLDialogElement>('dialog')
      dialog.close()
      fireEvent(dialog, new Event('close'))
      server.list = listing(undoneBatch())
      const reject = (): Promise<void> => request.release(json({ error: 'Invalid token' }, 401))

      // #when
      if (!isListFirst) await reject()
      comeBackToThePage()
      await screen.findByText(/^Undone Dec 23/)
      if (isListFirst) await reject()

      // #then
      expect(screen.queryByRole('alert')).toBeNull()
    },
  )

  it('leaves no problem on the batch after the question is canceled', async () => {
    // #given
    server.undo = json({ error: 'Invalid or expired token' }, 401)
    renderScreen()
    const dialog = await askToUndo()
    press('Undo', dialog)
    await within(dialog).findByRole('alert')

    // #when
    press('Cancel', dialog)

    // #then
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('says that the undo is saved while this device still syncs', async () => {
    // #given
    renderScreen()
    await screen.findByText('sync synced')
    const dialog = await askToUndo()
    const syncing = held()
    const answer = vi.mocked(globalThis.fetch).getMockImplementation()!
    vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => {
      if (new URL(String(input)).pathname === '/sync/pull') await syncing.answer(null)
      return answer(input, init)
    })

    // #when
    press('Undo', dialog)

    // #then
    const note = await screen.findByText('The undo is saved. Syncing this device…')
    expect(note.closest('[role=status]')).toHaveAttribute('aria-atomic', 'false')

    // #when
    await syncing.release(json({}))

    // #then
    expect(await screen.findByText('This device is up to date.')).toBeInTheDocument()
    expect(screen.queryByText(/Syncing/)).toBeNull()
  })

  describe.each([
    ['no answer', offline],
    ['a server error', broken],
  ])('after %s', (_name, answer) => {
    const UNSURE = 'The server didn’t confirm the undo.'

    beforeEach(() => {
      server.undo = answer
    })

    it('finds that it was undone, and syncs', async () => {
      // #given
      server.open = opened(undoneBatch({ not_undone: 1, can_undo: true }))
      renderScreen()

      // #when
      await confirmUndo()

      // #then
      expect(await screen.findByText(UNSURE)).toHaveFocus()
      expect(await screen.findByText('Checked again: it was undone.')).toBeInTheDocument()
      expect(screen.getByText(/1 change was kept/)).toBeInTheDocument()
      expect(await screen.findByText('This device is up to date.')).toBeInTheDocument()
    })

    it('finds that it wasn’t undone, and offers Undo again', async () => {
      // #given
      server.open = opened(batch(), added())
      renderScreen()

      // #when
      await confirmUndo()

      // #then
      expect(
        await screen.findByText('Checked again: it isn’t undone. You can try again.'),
      ).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Undo' })).toBeEnabled()
      expect(undoRequests()).toHaveLength(1)
    })

    it('offers to check instead of undoing again while the batch can’t be loaded', async () => {
      // #given
      server.open = offline
      renderScreen()
      await confirmUndo()
      const check = await screen.findByRole('button', { name: 'Check again' })
      expect(screen.getByText('This batch may have been undone.')).toBeInTheDocument()
      expect(
        screen.getByText(
          'Couldn’t load this batch again. Check it again before you undo anything.',
        ),
      ).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
      server.open = opened(undoneBatch())

      // #when
      fireEvent.click(check)

      // #then
      expect(await screen.findByText('Checked again: it was undone.')).toBeInTheDocument()
      expect(undoRequests()).toHaveLength(1)
    })
  })

  it.each([
    ['still not undone', batch()],
    ['already undone', undoneBatch()],
  ])('checks the batch even if a list showed it %s during the undo', async (_name, during) => {
    // #given
    const request = held()
    server.undo = request.answer
    server.open = offline
    renderScreen()
    await confirmUndo()
    server.list = listing(during, batch({ id: 'batch-0', summary: 'Add November' }))
    comeBackToThePage()
    await screen.findByText('Add November')

    // #when
    await request.release(broken)

    // #then
    const [row] = screen.getAllByRole('listitem')
    const check = await within(row).findByRole('button', { name: 'Check again' })
    expect(within(row).queryByRole('button', { name: 'Undo' })).toBeNull()

    // #when
    server.open = opened(undoneBatch())
    fireEvent.click(check)

    // #then
    expect(await screen.findByText('Checked again: it was undone.')).toBeInTheDocument()
  })

  it('does not count a list that arrives together with the undo’s answer as a check', async () => {
    // #given
    renderScreen()
    const dialog = await askToUndo()
    const both = held()
    const togetherWith =
      (answer: Answer): Answer =>
      async (cursor) => {
        await both.answer(null)
        return answer(cursor)
      }
    server.list = togetherWith(listing(batch()))
    server.undo = togetherWith(broken)
    server.open = offline
    comeBackToThePage()
    press('Undo', dialog)

    // #when
    await both.release(json({}))

    // #then
    expect(await screen.findByRole('button', { name: 'Check again' })).toBeInTheDocument()
    expect(screen.queryByText(/^Checked again/)).toBeNull()
  })

  it('counts a list asked for after the undo’s answer as a check', async () => {
    // #given
    server.undo = broken
    server.open = offline
    renderScreen()
    await confirmUndo()
    await screen.findByRole('button', { name: 'Check again' })
    server.list = listing(undoneBatch())

    // #when
    comeBackToThePage()

    // #then
    expect(await screen.findByText('Checked again: it was undone.')).toBeInTheDocument()
  })

  it('keeps a check that a list asked for before it arrives after', async () => {
    // #given
    server.undo = broken
    server.open = offline
    renderScreen()
    await confirmUndo()
    const check = await screen.findByRole('button', { name: 'Check again' })
    const earlier = held()
    server.list = earlier.answer
    comeBackToThePage()
    server.open = opened(undoneBatch())
    fireEvent.click(check)
    await screen.findByText('Checked again: it was undone.')

    // #when
    await earlier.release(listing(batch()))

    // #then
    expect(screen.getByText('Checked again: it was undone.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
  })

  it('does not bring back the batch from a list asked for before the undo', async () => {
    // #given
    server.open = opened(undoneBatch())
    renderScreen()
    const dialog = await askToUndo()
    const earlier = held()
    server.list = earlier.answer
    comeBackToThePage()
    press('Undo', dialog)
    await screen.findByText(/^Undone Dec 23/)

    // #when
    await earlier.release(listing(batch()))

    // #then
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull()
  })

  it('sends nothing when another account signed in meanwhile', async () => {
    // #given
    renderScreen()
    const dialog = await askToUndo()
    storeUserEmail('b@example.com')
    server.list = listing(batch({ id: 'batch-b', summary: 'Add November' }))

    // #when
    press('Undo', dialog)

    // #then
    expect(await screen.findByText('Add November')).toBeInTheDocument()
    expect(undoRequests()).toEqual([])
  })
})

describe('AiActivity undo of a batch that waits for receipts', () => {
  const kept: AiUndoResult['kept'] = [
    { type: 'expense', id: 'expense-1', name: 'Corner Cafe tea', reason: 'It was changed later' },
  ]

  it.each([
    [2, 'Undo 3 changes by Example AI and stop waiting for 2 receipts?'],
    [1, 'Undo 3 changes by Example AI and stop waiting for 1 receipt?'],
  ])('asks about both its changes and the %i it waits for', async (waiting_receipts, question) => {
    // #given
    server.list = listing(batch({ waiting_receipts }))
    renderScreen()

    // #when
    const dialog = await askToUndo()

    // #then
    expect(dialog).toHaveTextContent(question)
    expect(dialog).toHaveTextContent('What was changed or deleted since then is kept.')
  })

  it.each([
    [3, 'Stop waiting for 3 receipts?', 'Example AI asked for them.'],
    [1, 'Stop waiting for 1 receipt?', 'Example AI asked for it.'],
  ])('asks only about waiting when it waits for %i', async (waiting_receipts, question, app) => {
    // #given
    server.list = listing(batch({ id: 'batch-2' }), waitingBatch({ waiting_receipts }))
    renderScreen()

    // #when
    const dialog = await askToStopWaiting()

    // #then
    expect(within(dialog).getByRole('heading')).toHaveTextContent('Stop waiting')
    expect(within(dialog).getByText(question)).toBeInTheDocument()
    expect(dialog).toHaveTextContent(`${app} Your expenses stay as they are.`)
    expect(within(dialog).getByText('Example AI').tagName).toBe('BDI')
    expect(dialog).not.toHaveTextContent(/undo|changes/i)
  })

  it('says that it undid the changes and stopped waiting', async () => {
    // #given
    server.list = listing(batch({ waiting_receipts: 2 }))
    server.open = opened(undoneBatch({ waiting_receipts: 0 }))
    server.undo = undoResult({ stopped_waiting: 2 })
    renderScreen()

    // #when
    await confirmUndo()

    // #then
    expect(
      await screen.findByText('3 changes undone. No longer waiting for 2 receipts.'),
    ).toHaveFocus()
    expect(await screen.findByText('This device is up to date.')).toBeInTheDocument()
  })

  it('says that it stopped waiting, without a sync', async () => {
    // #given
    server.list = listing(waitingBatch({ waiting_receipts: 1 }))
    server.open = opened(stoppedBatch())
    server.undo = undoResult({ undone: 0, stopped_waiting: 1 })
    renderScreen()

    // #when
    await confirmStopWaiting()

    // #then
    expect(await screen.findByText('No longer waiting for 1 receipt.')).toHaveFocus()
    expect(await screen.findByText(/^Stopped waiting Dec 23/)).toBeInTheDocument()
    expect(screen.queryByRole('button')).toBeNull()
    expect(screen.getByRole('listitem')).not.toHaveTextContent(/change|undo|device/i)
  })

  it('lists what was kept when it only stopped waiting', async () => {
    // #given
    server.list = listing(batch({ waiting_receipts: 2 }))
    server.open = opened(allKeptBatch())
    server.undo = undoResult({ undone: 0, kept, stopped_waiting: 2 })
    renderScreen()

    // #when
    await confirmUndo()

    // #then
    expect(
      await screen.findByText('No longer waiting for 2 receipts. This was kept:'),
    ).toHaveFocus()
    expect(screen.getByRole('list', { name: 'Kept' })).toHaveTextContent('Corner Cafe tea')
    expect(await screen.findByRole('button', { name: 'Undo' })).toBeEnabled()
    expect(screen.queryByText(/^Undone/)).toBeNull()
  })

  it('shows a batch that only stopped waiting as that, with all its changes to undo', async () => {
    // #given
    server.list = listing(allKeptBatch())

    // #when
    renderScreen()

    // #then
    expect(
      await screen.findByText(/^Stopped waiting Dec 23.* · 3 changes were kept$/),
    ).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Undo' })).toBeEnabled()
  })

  it.each([
    [401, 'Couldn’t stop waiting. This device’s sign-in wasn’t accepted.'],
    [404, 'The server no longer has this batch, so there’s nothing left to stop.'],
    [409, 'Couldn’t stop waiting. This batch is busy.'],
  ])('says in the same words what went wrong (%i)', async (status, text) => {
    // #given
    server.list = listing(waitingBatch())
    server.open = opened(waitingBatch())
    server.undo = json({ error: 'This batch is busy' }, status)
    renderScreen()

    // #when
    await confirmStopWaiting()

    // #then
    expect(await screen.findByText(text, { exact: false })).toBeInTheDocument()
  })

  it.each([
    ['its changes', batch(), undoneBatch(), 'Undo', 'Undo 3 changes by Example AI?'],
    ['its waiting', waitingBatch(), stoppedBatch(), 'Stop waiting', 'Stop waiting for 3 receipts?'],
  ])(
    'keeps the question about %s as it was asked while the answer is under way',
    async (_name, before, after, button, question) => {
      // #given
      const request = held()
      server.list = listing(before)
      server.undo = request.answer
      renderScreen()
      press(button, await screen.findByRole('listitem'))
      press(button, screen.getByRole('dialog'))
      server.list = listing(after, batch({ id: 'batch-0', summary: 'Add November' }))

      // #when
      comeBackToThePage()
      await screen.findByText('Add November')

      // #then
      expect(screen.getByRole('dialog')).toHaveTextContent(question)
    },
  )

  describe('when the answer is lost', () => {
    beforeEach(() => {
      server.undo = offline
      server.list = listing(waitingBatch())
    })

    it('finds that it stopped waiting, without a sync', async () => {
      // #given
      server.open = opened(stoppedBatch())
      renderScreen()

      // #when
      await confirmStopWaiting()

      // #then
      expect(
        await screen.findByText('The server didn’t confirm that it stopped waiting.'),
      ).toHaveFocus()
      expect(await screen.findByText('Checked again: it stopped waiting.')).toBeInTheDocument()
      await settled()
      expect(screen.getByRole('listitem')).not.toHaveTextContent(/change|undo|device/i)
    })

    it('finds that it still waits, and offers to stop again', async () => {
      // #given
      server.open = opened(waitingBatch())
      renderScreen()

      // #when
      await confirmStopWaiting()

      // #then
      expect(
        await screen.findByText('Checked again: it’s still waiting. You can try again.'),
      ).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Stop waiting' })).toBeEnabled()
    })

    it('offers to check while the batch can’t be loaded', async () => {
      // #given
      server.open = offline
      renderScreen()

      // #when
      await confirmStopWaiting()

      // #then
      expect(await screen.findByRole('button', { name: 'Check again' })).toBeInTheDocument()
      expect(screen.getByText('This batch may have stopped waiting.')).toBeInTheDocument()
      expect(
        screen.getByText('Couldn’t load this batch again. Check it again before you try again.'),
      ).toBeInTheDocument()
      expect(screen.queryByRole('button', { name: 'Stop waiting' })).toBeNull()
    })

    it('finds that it only stopped waiting when every change was kept', async () => {
      // #given
      server.list = listing(batch({ waiting_receipts: 2 }))
      server.open = opened(allKeptBatch())
      renderScreen()

      // #when
      await confirmUndo()

      // #then
      expect(await screen.findByText('Checked again: it stopped waiting.')).toBeInTheDocument()
      await settled()
      expect(screen.queryByText(/it was undone|This device|The undo is saved/)).toBeNull()
    })

    it('finds that a receipt was undone that arrived before it stopped waiting', async () => {
      // #given
      server.open = opened(undoneBatch({ changes: 1, waiting_receipts: 0 }))
      renderScreen()

      // #when
      await confirmStopWaiting()

      // #then
      expect(await screen.findByText('Checked again: it was undone.')).toBeInTheDocument()
      expect(await screen.findByText('This device is up to date.')).toBeInTheDocument()
    })

    it('finds that nothing waits any more when every file arrived', async () => {
      // #given
      server.open = opened(
        batch({ changes: 3, not_undone: 3, waiting_receipts: 0 }),
        addedReceipt(),
      )
      renderScreen()

      // #when
      await confirmStopWaiting()

      // #then
      expect(
        await screen.findByText('Checked again: it isn’t waiting for receipts any more.'),
      ).toBeInTheDocument()
      expect(screen.queryByText(/still waiting|try again/)).toBeNull()
    })

    it('does not take a file that arrived for an undo', async () => {
      // #given
      server.list = listing(batch({ waiting_receipts: 1 }))
      server.open = opened(batch({ changes: 4, not_undone: 4, waiting_receipts: 0 }), added())
      renderScreen()

      // #when
      await confirmUndo()

      // #then
      expect(
        await screen.findByText('Checked again: it isn’t undone. You can try again.'),
      ).toBeInTheDocument()
    })
  })
})
