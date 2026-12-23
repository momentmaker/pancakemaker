import { act, cleanup, screen } from '@testing-library/react'
import { useCallback, useState, type ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { storeToken, storeUserEmail } from '../sync/api-client.js'
import { installFakeSyncServer } from '../sync/test-sync-server.js'
import { renderWithProviders, setupTestDb } from '../test-utils.js'
import { useAskAi } from './useAskAi.js'
import { useLoadOnReturn } from './useLoadOnReturn.js'

const getAnswer = vi.fn(async () => ({ success: true as const, data: 'answer' }))
const accountChanged = vi.fn()

function Page(): ReactNode {
  const [answers, setAnswers] = useState(0)
  const { ask } = useAskAi('a@example.com', () => accountChanged(answers))
  const load = useCallback(async (): Promise<void> => {
    if (await ask(getAnswer)) setAnswers((count) => count + 1)
  }, [ask])
  useLoadOnReturn(load)
  return <p>{answers} answers</p>
}

const wait = (ms: number): Promise<void> => act(() => new Promise((done) => setTimeout(done, ms)))

beforeEach(async () => {
  localStorage.clear()
  vi.clearAllMocks()
  await setupTestDb()
  installFakeSyncServer()
  storeToken('test-token')
  storeUserEmail('a@example.com')
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('useAskAi with an inline onAccountChanged', () => {
  it('loads once', async () => {
    // #when
    renderWithProviders(<Page />)
    await wait(100)

    // #then
    expect(getAnswer).toHaveBeenCalledTimes(1)
  })

  it('calls the newest one', async () => {
    // #given
    renderWithProviders(<Page />)
    await screen.findByText('1 answers')
    storeUserEmail('b@example.com')

    // #when
    window.dispatchEvent(new Event('online'))
    await wait(0)

    // #then
    expect(accountChanged).toHaveBeenLastCalledWith(1)
  })
})
