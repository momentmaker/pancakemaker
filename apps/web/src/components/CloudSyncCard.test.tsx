import { screen, fireEvent, cleanup } from '@testing-library/react'
import { Routes, Route } from 'react-router-dom'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { CloudSyncCard } from './CloudSyncCard.js'
import { storeToken, storeUserEmail } from '../sync/api-client.js'
import { installFakeSyncServer } from '../sync/test-sync-server.js'
import { renderWithProviders, setupTestDb } from '../test-utils.js'

function renderCard(): void {
  renderWithProviders(
    <Routes>
      <Route path="/" element={<CloudSyncCard />} />
      <Route path="/auth/login" element={<p>Sign-in screen</p>} />
    </Routes>,
  )
}

beforeEach(async () => {
  localStorage.clear()
  await setupTestDb()
  installFakeSyncServer()
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('CloudSyncCard when this device was signed out', () => {
  beforeEach(() => {
    storeUserEmail('you@example.com')
  })

  it('says which account this device was signed out of', () => {
    // #when
    renderCard()

    // #then
    expect(screen.getByText('you@example.com')).toBeInTheDocument()
  })

  it('offers to sign in again', () => {
    // #given
    renderCard()

    // #when
    fireEvent.click(screen.getByRole('button', { name: 'Sign in again' }))

    // #then
    expect(screen.getByText('Sign-in screen')).toBeInTheDocument()
  })

  it('does not offer codes for new devices', () => {
    // #when
    renderCard()

    // #then
    expect(screen.queryByRole('button', { name: 'Add a device' })).toBeNull()
  })
})

describe('CloudSyncCard when signed in', () => {
  it('shows signed out when making a device code finds the sign-in rejected', async () => {
    // #given
    const server = installFakeSyncServer()
    storeToken('test-token')
    storeUserEmail('you@example.com')
    renderCard()
    await screen.findByText('All changes synced.')
    server.rejectedPaths = ['/auth/device-code', '/auth/refresh', '/sync/push', '/sync/pull']

    // #when
    fireEvent.click(screen.getByRole('button', { name: 'Add a device' }))

    // #then
    expect(await screen.findByRole('button', { name: 'Sign in again' })).toBeInTheDocument()
  })

  it('offers codes for new devices', () => {
    // #given
    storeToken('test-token')
    storeUserEmail('you@example.com')

    // #when
    renderCard()

    // #then
    expect(screen.getByRole('button', { name: 'Add a device' })).toBeInTheDocument()
  })
})

describe('CloudSyncCard when never signed in', () => {
  it('offers to sign in', () => {
    // #when
    renderCard()

    // #then
    expect(screen.getByRole('button', { name: 'Sign in with email' })).toBeInTheDocument()
  })
})
