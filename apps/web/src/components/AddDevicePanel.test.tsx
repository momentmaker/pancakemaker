import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { AddDevicePanel } from './AddDevicePanel.js'
import { storeToken } from '../sync/api-client.js'

function respondWith(status: number, body: unknown): void {
  vi.spyOn(globalThis, 'fetch').mockImplementation(
    async () => new Response(JSON.stringify(body), { status }),
  )
}

function minutesFromNow(minutes: number): string {
  return new Date(Date.now() + minutes * 60_000).toISOString()
}

function requestCode(onSignInRejected: () => void = () => {}): void {
  render(<AddDevicePanel onSignInRejected={onSignInRejected} />)
  fireEvent.click(screen.getByRole('button', { name: 'Add a device' }))
}

beforeEach(() => {
  localStorage.clear()
  storeToken('jwt')
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('AddDevicePanel', () => {
  it('shows the code after requesting one', async () => {
    // #given
    respondWith(200, { email: 'you@example.com', code: '482913', expiresAt: minutesFromNow(15) })

    // #when
    requestCode()

    // #then
    expect(await screen.findByText('482913')).toBeTruthy()
  })

  it('names the account to sign in with', async () => {
    // #given
    respondWith(200, { email: 'you@example.com', code: '482913', expiresAt: minutesFromNow(15) })

    // #when
    requestCode()

    // #then
    expect(await screen.findByText('you@example.com')).toBeTruthy()
  })

  it('shows how long the code lasts', async () => {
    // #given
    respondWith(200, { email: 'you@example.com', code: '482913', expiresAt: minutesFromNow(15) })

    // #when
    requestCode()

    // #then
    expect(await screen.findByText(/Expires in 1[45]:\d\d/)).toBeTruthy()
  })

  it('offers a new code once the code has expired', async () => {
    // #given
    respondWith(200, { email: 'you@example.com', code: '482913', expiresAt: minutesFromNow(-1) })

    // #when
    requestCode()

    // #then
    expect(await screen.findByRole('button', { name: 'New code' })).toBeTruthy()
  })

  it('shows the server error when the request fails', async () => {
    // #given
    respondWith(500, { error: 'Server error' })

    // #when
    requestCode()

    // #then
    expect(await screen.findByText('Server error')).toBeTruthy()
  })
})

describe('AddDevicePanel when the server rejects the sign-in', () => {
  it('reports the rejected sign-in', async () => {
    // #given
    respondWith(401, { error: 'Invalid or expired token' })
    const onSignInRejected = vi.fn()

    // #when
    requestCode(onSignInRejected)

    // #then
    await waitFor(() => expect(onSignInRejected).toHaveBeenCalled())
  })

  it('does not report a server error as a rejected sign-in', async () => {
    // #given
    respondWith(500, { error: 'Server error' })
    const onSignInRejected = vi.fn()

    // #when
    requestCode(onSignInRejected)
    await screen.findByText('Server error')

    // #then
    expect(onSignInRejected).not.toHaveBeenCalled()
  })
})
