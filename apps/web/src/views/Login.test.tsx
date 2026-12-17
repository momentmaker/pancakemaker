import { screen, fireEvent, cleanup } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { Login } from './Login.js'
import { getStoredToken } from '../sync/api-client.js'
import { renderWithProviders, setupTestDb } from '../test-utils.js'

beforeEach(async () => {
  localStorage.clear()
  await setupTestDb()
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('Login', () => {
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
})
