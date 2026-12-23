import { screen, fireEvent, cleanup, waitFor, within, act } from '@testing-library/react'
import type { ReactNode } from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { AiConnectionCard } from './AiConnectionCard.js'
import { storeToken, storeUserEmail, clearToken, clearUserEmail } from '../sync/api-client.js'
import type { AiConnection } from '../sync/ai-api.js'
import { useSync } from '../sync/SyncContext.js'
import { installFakeSyncServer, type FakeSyncServer } from '../sync/test-sync-server.js'
import { renderWithProviders, setupTestDb } from '../test-utils.js'

const ADDRESS = 'https://api.example.com/mcp'

const connection = (changes: Partial<AiConnection> = {}): AiConnection => ({
  id: 'one',
  client_name: 'Example AI',
  redirect_host: 'ai.example.com',
  access: 'read',
  created_at: '2026-12-01T12:00:00.000Z',
  last_used_at: '2026-12-20T12:00:00.000Z',
  ...changes,
})

type Answer = () => Response | Promise<Response>

interface FakeAiServer {
  list: Answer
  remove: Answer
  code: Answer
  removed: string[]
  listRequests: number
  sync: FakeSyncServer
}

const json =
  (body: unknown, status = 200): Answer =>
  () =>
    new Response(JSON.stringify(body), { status })

const listing = (...connections: AiConnection[]): Answer => json({ address: ADDRESS, connections })

const offline: Answer = () => Promise.reject(new TypeError('Failed to fetch'))

function held(): { answer: Answer; release: (answer: Answer) => Promise<void> } {
  let resolve: (response: Response) => void = () => {}
  const promise = new Promise<Response>((done) => {
    resolve = done
  })
  return {
    answer: () => promise,
    release: async (answer) => {
      const response = await answer()
      await act(async () => resolve(response))
    },
  }
}

let server: FakeAiServer

function installServer(): FakeAiServer {
  const sync = installFakeSyncServer()
  const syncFetch = vi.mocked(globalThis.fetch).getMockImplementation()!
  const fake: FakeAiServer = {
    list: listing(connection()),
    remove: json({ ok: true }),
    code: json({
      email: 'a@example.com',
      code: '482913',
      expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(),
    }),
    removed: [],
    listRequests: 0,
    sync,
  }
  vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => {
    const { pathname } = new URL(String(input))
    if (!sync.rejectedPaths.includes(pathname)) {
      if (pathname === '/ai/connections') {
        fake.listRequests++
        return fake.list()
      }
      if (pathname.startsWith('/ai/connections/') && init?.method === 'DELETE') {
        fake.removed.push(pathname.slice('/ai/connections/'.length))
        return fake.remove()
      }
      if (pathname === '/auth/device-code') return fake.code()
    }
    return syncFetch(input, init)
  })
  return fake
}

function SyncProbe(): ReactNode {
  return <p>sync {useSync().status}</p>
}

function renderCard(): void {
  renderWithProviders(
    <>
      <AiConnectionCard />
      <SyncProbe />
    </>,
  )
}

function signIn(email = 'a@example.com'): void {
  storeToken('test-token')
  storeUserEmail(email)
}

const title = (): HTMLElement | null => screen.queryByRole('heading', { name: 'AI connection' })

const comeBackToThePage = (): void => {
  fireEvent(document, new Event('visibilitychange'))
}

const comeBackOnline = (): void => {
  fireEvent(window, new Event('online'))
}

const settled = (): Promise<void> => act(() => new Promise((done) => setTimeout(done, 0)))

async function askToDisconnect(name = 'Example AI'): Promise<HTMLElement> {
  fireEvent.click(await screen.findByRole('button', { name: `Disconnect ${name}` }))
  return screen.getByRole('dialog')
}

const press = (dialog: HTMLElement, name: string): void => {
  fireEvent.click(within(dialog).getByRole('button', { name }))
}

function useClipboard(writeText: (text: string) => Promise<void>): void {
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
}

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
  vi.useRealTimers()
  vi.restoreAllMocks()
  Reflect.deleteProperty(dialogPrototype, 'showModal')
  Reflect.deleteProperty(dialogPrototype, 'close')
  Reflect.deleteProperty(navigator, 'clipboard')
})

describe('AiConnectionCard visibility', () => {
  it('shows nothing when signed out', async () => {
    // #given
    clearToken()
    clearUserEmail()

    // #when
    renderCard()
    await settled()

    // #then
    expect(title()).toBeNull()
    expect(server.listRequests).toBe(0)
  })

  it('shows nothing when this device’s sign-in was rejected earlier', async () => {
    // #given
    clearToken()

    // #when
    renderCard()
    await settled()

    // #then
    expect(title()).toBeNull()
  })

  it('shows nothing while loading for the first time', async () => {
    // #given
    server.list = held().answer

    // #when
    renderCard()
    await settled()

    // #then
    expect(title()).toBeNull()
  })

  it.each([
    ['offline', offline],
    ['a server error', json({ error: 'Server error' }, 500)],
    ['a server without the AI connection', json({ error: 'Not set up', code: 'ai_off' }, 404)],
  ])('shows nothing when the first load meets %s', async (_name, answer) => {
    // #given
    server.list = answer

    // #when
    renderCard()
    await settled()

    // #then
    expect(server.listRequests).toBeGreaterThan(0)
    expect(title()).toBeNull()
  })

  it('appears after signing in and goes away after signing out, without a reload', async () => {
    // #given
    clearToken()
    clearUserEmail()
    renderCard()

    // #when
    signIn()
    fireEvent(window, new StorageEvent('storage'))

    // #then
    expect(await screen.findByText(ADDRESS)).toBeInTheDocument()

    // #when
    clearToken()
    clearUserEmail()
    fireEvent(window, new StorageEvent('storage'))

    // #then
    await waitFor(() => expect(title()).toBeNull())
  })

  it('ignores an answer that arrives after signing out', async () => {
    // #given
    const request = held()
    server.list = request.answer
    renderCard()
    await settled()
    clearToken()
    clearUserEmail()

    // #when
    await request.release(listing(connection()))

    // #then
    expect(title()).toBeNull()
  })

  it('ignores an answer meant for an earlier account', async () => {
    // #given
    const request = held()
    server.list = request.answer
    renderCard()
    await settled()
    storeUserEmail('b@example.com')

    // #when
    await request.release(listing(connection()))

    // #then
    expect(screen.queryByText('Example AI')).toBeNull()
  })
})

describe('AiConnectionCard reloading', () => {
  it('shows a connection approved in another tab on coming back', async () => {
    // #given
    server.list = listing()
    renderCard()
    await screen.findByText('No AI apps connected yet.')
    server.list = listing(connection())

    // #when
    comeBackToThePage()

    // #then
    expect(await screen.findByText('Example AI')).toBeInTheDocument()
  })

  it('appears when the browser comes back online', async () => {
    // #given
    server.list = offline
    renderCard()
    await settled()
    server.list = listing(connection())

    // #when
    comeBackOnline()

    // #then
    expect(await screen.findByText('Example AI')).toBeInTheDocument()
  })

  it('stops loading once it is gone', async () => {
    // #given
    renderCard()
    await screen.findByText('Example AI')
    cleanup()
    const { listRequests } = server

    // #when
    comeBackOnline()
    comeBackToThePage()
    await settled()

    // #then
    expect(server.listRequests).toBe(listRequests)
  })

  it('keeps the card when a later load fails', async () => {
    // #given
    renderCard()
    await screen.findByText('Example AI')
    server.list = offline

    // #when
    comeBackToThePage()
    await settled()

    // #then
    expect(screen.getByText('Example AI')).toBeInTheDocument()
  })

  it('goes away when the server has since turned the AI connection off', async () => {
    // #given
    renderCard()
    await screen.findByText('Example AI')
    server.list = json({ error: 'Not set up', code: 'ai_off' }, 404)

    // #when
    comeBackToThePage()

    // #then
    await waitFor(() => expect(title()).toBeNull())
  })

  it('shows signed out when the server rejects the sign-in', async () => {
    // #given
    renderCard()
    await screen.findByText('Example AI')
    await screen.findByText('sync synced')
    server.sync.rejectedPaths = ['/ai/connections', '/auth/refresh', '/sync/push', '/sync/pull']

    // #when
    comeBackToThePage()

    // #then
    expect(await screen.findByText('sync signed-out')).toBeInTheDocument()
    expect(title()).toBeNull()
  })
})

describe('AiConnectionCard address', () => {
  it('shows the address to add, with what a connected AI can see', async () => {
    // #when
    renderCard()

    // #then
    expect(await screen.findByText(ADDRESS)).toBeInTheDocument()
    expect(
      screen.getByText(
        'Connect your own AI app, such as Claude, to ask about your expenses, or to change them if you allow it. Add this address in the app:',
      ),
    ).toBeInTheDocument()
    expect(
      screen.getByText(
        'A connected AI, and the company that runs it, can see the expenses and receipts it reads.',
      ),
    ).toBeInTheDocument()
  })

  it('copies the address and says so for two seconds', async () => {
    // #given
    const writeText = vi.fn(async () => {})
    useClipboard(writeText)
    renderCard()
    const copy = await screen.findByRole('button', { name: 'Copy' })
    vi.useFakeTimers()

    // #when
    await act(async () => fireEvent.click(copy))

    // #then
    expect(writeText).toHaveBeenCalledWith(ADDRESS)
    expect(screen.getByRole('button', { name: 'Copied' })).toBeInTheDocument()

    // #when
    await act(() => vi.advanceTimersByTimeAsync(1999))

    // #then
    expect(screen.getByRole('button', { name: 'Copied' })).toBeInTheDocument()

    // #when
    await act(() => vi.advanceTimersByTimeAsync(1))

    // #then
    expect(screen.getByRole('button', { name: 'Copy' })).toBeInTheDocument()
  })

  it('starts the two seconds again when copied again', async () => {
    // #given
    useClipboard(async () => {})
    renderCard()
    const copy = await screen.findByRole('button', { name: 'Copy' })
    vi.useFakeTimers()
    await act(async () => fireEvent.click(copy))
    await act(() => vi.advanceTimersByTimeAsync(1500))

    // #when
    await act(async () => fireEvent.click(copy))
    await act(() => vi.advanceTimersByTimeAsync(1999))

    // #then
    expect(copy).toHaveTextContent('Copied')

    // #when
    await act(() => vi.advanceTimersByTimeAsync(1))

    // #then
    expect(copy).toHaveTextContent('Copy')
  })

  it.each([
    ['is refused', () => useClipboard(() => Promise.reject(new Error('Not allowed')))],
    ['isn’t offered by the browser', () => Reflect.deleteProperty(navigator, 'clipboard')],
  ])('says to select the address when copying %s', async (_name, prepare) => {
    // #given
    prepare()
    renderCard()

    // #when
    fireEvent.click(await screen.findByRole('button', { name: 'Copy' }))

    // #then
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Couldn’t copy. Select the address instead.',
    )
  })
})

describe('AiConnectionCard sign-in code', () => {
  it('shows a code and where to use it', async () => {
    // #given
    renderCard()

    // #when
    fireEvent.click(await screen.findByRole('button', { name: 'Show a sign-in code' }))

    // #then
    const code = await screen.findByText('482913')
    expect(code.parentElement).toHaveTextContent(
      'Use a@example.com and this code on the page your AI app opens.',
    )
  })

  it('keeps the code on screen when coming back to the page', async () => {
    // #given
    renderCard()
    fireEvent.click(await screen.findByRole('button', { name: 'Show a sign-in code' }))
    await screen.findByText('482913')

    // #when
    comeBackToThePage()
    await settled()

    // #then
    expect(screen.getByText('482913')).toBeInTheDocument()
  })

  it('shows signed out when making a code finds the sign-in rejected', async () => {
    // #given
    renderCard()
    await screen.findByText('sync synced')
    const button = await screen.findByRole('button', { name: 'Show a sign-in code' })
    server.sync.rejectedPaths = ['/auth/device-code', '/auth/refresh', '/sync/push', '/sync/pull']

    // #when
    fireEvent.click(button)

    // #then
    expect(await screen.findByText('sync signed-out')).toBeInTheDocument()
    expect(title()).toBeNull()
  })
})

describe('AiConnectionCard connections', () => {
  it('says when no apps are connected', async () => {
    // #given
    server.list = listing()

    // #when
    renderCard()

    // #then
    expect(await screen.findByText('No AI apps connected yet.')).toBeInTheDocument()
  })

  it.each([
    ['an app is connected', [connection()]],
    ['no app is connected', []],
  ])('leads to the AI activity when %s', async (_name, connections) => {
    // #given
    server.list = listing(...connections)

    // #when
    renderCard()

    // #then
    expect(await screen.findByRole('link', { name: 'AI activity' })).toHaveAttribute(
      'href',
      '/settings/ai-activity',
    )
  })

  it('shows each app’s name, access and dates', async () => {
    // #given
    server.list = listing(
      connection(),
      connection({ id: 'two', client_name: 'Other AI', access: 'edit', last_used_at: null }),
    )

    // #when
    renderCard()
    const [first, second] = await screen.findAllByRole('listitem')

    // #then
    expect(within(first).getByText('Example AI')).toBeInTheDocument()
    expect(within(first).getByText('Can read')).toBeInTheDocument()
    expect(within(first).getByText('Last used Dec 20, 2026')).toBeInTheDocument()
    expect(within(first).getByText('Connected Dec 1, 2026')).toBeInTheDocument()
    expect(within(second).getByText('Can read and edit')).toBeInTheDocument()
    expect(within(second).getByText('Not used yet')).toBeInTheDocument()
  })

  it('asks before disconnecting', async () => {
    // #given
    renderCard()

    // #when
    const dialog = await askToDisconnect()

    // #then
    expect(dialog).toHaveTextContent(
      'Disconnect Example AI? It will stop seeing your expenses right away.',
    )
    expect(server.removed).toEqual([])
  })

  it('keeps the app when the question is canceled', async () => {
    // #given
    renderCard()
    const dialog = await askToDisconnect()

    // #when
    press(dialog, 'Cancel')

    // #then
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByText('Example AI')).toBeInTheDocument()
    expect(server.removed).toEqual([])
  })

  it('takes the app off the list once disconnected', async () => {
    // #given
    renderCard()
    const dialog = await askToDisconnect()

    // #when
    press(dialog, 'Disconnect')

    // #then
    expect(await screen.findByText('No AI apps connected yet.')).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(server.removed).toEqual(['one'])
  })

  it('moves focus to the card’s heading once disconnected', async () => {
    // #given
    renderCard()
    const dialog = await askToDisconnect()

    // #when
    press(dialog, 'Disconnect')
    await screen.findByText('No AI apps connected yet.')

    // #then
    expect(title()).toHaveFocus()
  })

  it('shows signed out when disconnecting finds the sign-in rejected', async () => {
    // #given
    renderCard()
    await screen.findByText('sync synced')
    const dialog = await askToDisconnect()
    server.sync.rejectedPaths = ['/ai/connections/one', '/auth/refresh', '/sync/push', '/sync/pull']

    // #when
    press(dialog, 'Disconnect')

    // #then
    expect(await screen.findByText('sync signed-out')).toBeInTheDocument()
    expect(title()).toBeNull()
  })

  it('disables the buttons while disconnecting', async () => {
    // #given
    server.remove = held().answer
    renderCard()
    const dialog = await askToDisconnect()

    // #when
    press(dialog, 'Disconnect')

    // #then
    for (const name of ['Cancel', 'Disconnect', 'Close']) {
      expect(within(dialog).getByRole('button', { name })).toBeDisabled()
    }
  })

  it('treats a connection the server no longer has as disconnected', async () => {
    // #given
    server.remove = json({ error: 'Connection not found' }, 404)
    renderCard()
    const dialog = await askToDisconnect()

    // #when
    press(dialog, 'Disconnect')

    // #then
    expect(await screen.findByText('No AI apps connected yet.')).toBeInTheDocument()
  })

  it.each([
    ['offline', offline],
    ['a server error', json({ error: 'Server error' }, 500)],
  ])('keeps the app and says so when disconnecting meets %s', async (_name, answer) => {
    // #given
    server.remove = answer
    renderCard()
    const dialog = await askToDisconnect()

    // #when
    press(dialog, 'Disconnect')

    // #then
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Couldn’t disconnect. Try again.',
    )
    expect(screen.getByRole('listitem')).toHaveTextContent('Example AI')
    expect(within(dialog).getByRole('button', { name: 'Disconnect' })).toBeEnabled()
  })

  it('asks again without the earlier message', async () => {
    // #given
    server.remove = offline
    renderCard()
    const dialog = await askToDisconnect()
    press(dialog, 'Disconnect')
    await within(dialog).findByRole('alert')
    press(dialog, 'Cancel')

    // #when
    const reopened = await askToDisconnect()

    // #then
    expect(within(reopened).queryByRole('alert')).toBeNull()
  })

  it('does not bring a disconnected app back from a list asked for earlier', async () => {
    // #given
    renderCard()
    await screen.findByText('Example AI')
    const earlier = held()
    server.list = earlier.answer
    comeBackToThePage()
    press(await askToDisconnect(), 'Disconnect')
    await screen.findByText('No AI apps connected yet.')

    // #when
    await earlier.release(listing(connection()))

    // #then
    expect(screen.queryByText('Example AI')).toBeNull()
  })
})
