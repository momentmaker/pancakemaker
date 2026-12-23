import { screen, fireEvent, cleanup } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { Login } from './Login.js'
import { getStoredToken, getStoredUserEmail, storeUserEmail } from '../sync/api-client.js'
import { logSyncEntry } from '@pancakemaker/ledger/queries'
import { renderWithProviders, setupTestDb, getTestDb } from '../test-utils.js'

beforeEach(async () => {
  localStorage.clear()
  await setupTestDb()
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('Login', () => {
  it('fills in the account email when this device was signed out', () => {
    // #given
    storeUserEmail('you@example.com')

    // #when
    renderWithProviders(<Login />, '/login')

    // #then
    expect(screen.getByPlaceholderText('you@example.com')).toHaveValue('you@example.com')
  })

  it('clears the stored token when reconciling local data fails', async () => {
    // #given
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url.includes('/auth/magic-link')) {
        return new Response(JSON.stringify({ ok: true }), { status: 200 })
      }
      if (url.includes('/auth/verify-code')) {
        return new Response(
          JSON.stringify({
            token: 'jwt',
            user: { id: 'server-user-id', email: 'real@email.com', baseCurrency: 'USD' },
          }),
          { status: 200 },
        )
      }
      return new Response(JSON.stringify({ error: 'Server error' }), { status: 500 })
    })
    renderWithProviders(<Login />, '/login')
    fireEvent.change(screen.getByPlaceholderText('you@example.com'), {
      target: { value: 'real@email.com' },
    })
    fireEvent.submit(screen.getByPlaceholderText('you@example.com').closest('form')!)
    await screen.findByText(/enter the code/i)

    // #when
    fireEvent.paste(screen.getAllByRole('textbox')[0], {
      clipboardData: { getData: () => '123456' },
    })
    await screen.findByText(/failed to sync/i)

    // #then
    expect(getStoredToken()).toBeNull()
  })

  it('keeps the account this device was signed out of when switching is refused', async () => {
    // #given
    storeUserEmail('first@example.com')
    const { db, state } = getTestDb()
    await logSyncEntry(db, state.userId, 'tags', 'tag-1', 'delete', { id: 'tag-1' })
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)
      if (url.includes('/auth/magic-link')) {
        return new Response(JSON.stringify({ ok: true }), { status: 200 })
      }
      if (url.includes('/auth/verify-code')) {
        return new Response(
          JSON.stringify({
            token: 'jwt',
            user: { id: 'server-user-id', email: 'real@email.com', baseCurrency: 'USD' },
          }),
          { status: 200 },
        )
      }
      return new Response(JSON.stringify({ error: 'Server error' }), { status: 500 })
    })
    renderWithProviders(<Login />, '/login')
    fireEvent.change(screen.getByPlaceholderText('you@example.com'), {
      target: { value: 'real@email.com' },
    })
    fireEvent.submit(screen.getByPlaceholderText('you@example.com').closest('form')!)
    await screen.findByText(/enter the code/i)

    // #when
    fireEvent.paste(screen.getAllByRole('textbox')[0], {
      clipboardData: { getData: () => '123456' },
    })
    await screen.findByText(/sign in to that account first/i)

    // #then
    expect(getStoredUserEmail()).toBe('first@example.com')
  })

  function mockServerWithoutEmail(): void {
    vi.spyOn(globalThis, 'fetch').mockImplementation(
      async () =>
        new Response(
          JSON.stringify({
            error: 'Email sign-in is not set up on this server',
            code: 'email_not_configured',
          }),
          { status: 503 },
        ),
    )
  }

  function submitEmail(email: string): void {
    fireEvent.change(screen.getByPlaceholderText('you@example.com'), {
      target: { value: email },
    })
    fireEvent.submit(screen.getByPlaceholderText('you@example.com').closest('form')!)
  }

  it('asks for a code from a signed-in device when the server has no email', async () => {
    // #given
    mockServerWithoutEmail()
    renderWithProviders(<Login />, '/login')

    // #when
    submitEmail('you@example.com')

    // #then
    expect(await screen.findByText(/Settings → Add a device/)).toBeTruthy()
  })

  it('hides the mail app button when the server has no email', async () => {
    // #given
    mockServerWithoutEmail()
    renderWithProviders(<Login />, '/login')

    // #when
    submitEmail('you@example.com')
    await screen.findByText(/Settings → Add a device/)

    // #then
    expect(screen.queryByText('Open Mail App')).toBeNull()
  })

  function chooseDeviceCode(email: string): void {
    fireEvent.change(screen.getByPlaceholderText('you@example.com'), {
      target: { value: email },
    })
    fireEvent.click(screen.getByRole('button', { name: 'I have a code from another device' }))
  }

  it('goes straight to code entry when the person has a code from another device', async () => {
    // #given
    renderWithProviders(<Login />, '/login')

    // #when
    chooseDeviceCode('you@example.com')

    // #then
    expect(await screen.findByText('Enter the code from your other device')).toBeTruthy()
  })

  it('sends no email when the person has a code from another device', async () => {
    // #given
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    renderWithProviders(<Login />, '/login')

    // #when
    chooseDeviceCode('you@example.com')
    await screen.findByText('Enter the code from your other device')

    // #then
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('asks for the email before going to code entry', () => {
    // #given
    renderWithProviders(<Login />, '/login')

    // #when
    chooseDeviceCode('')

    // #then
    expect(screen.getByText(/Enter the email you use on your other device/)).toBeTruthy()
  })

  it('shows which email the code is for when the server has no email', async () => {
    // #given
    mockServerWithoutEmail()
    renderWithProviders(<Login />, '/login')

    // #when
    submitEmail('you@example.com')

    // #then
    expect(await screen.findByText('you@example.com')).toBeTruthy()
  })
})
