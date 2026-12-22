import { cleanup, renderHook, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DatabaseProvider } from '../db/DatabaseContext.js'
import { getRenewalRadar } from '../db/renewals.js'
import { SyncProvider } from '../sync/SyncContext.js'
import { setupTestDb } from '../test-utils.js'
import { useRenewalRadar } from './useRenewalRadar.js'

vi.mock('../db/renewals.js', () => ({
  getRenewalRadar: vi.fn().mockResolvedValue({ upcoming: [] }),
}))

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

describe('useRenewalRadar', () => {
  it('counts from the local date', async () => {
    // #given
    const { db } = await setupTestDb()
    vi.stubEnv('TZ', 'America/Los_Angeles')
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-01-01T04:00:00Z') })

    // #when
    renderHook(() => useRenewalRadar(30), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <DatabaseProvider database={db}>
          <SyncProvider>{children}</SyncProvider>
        </DatabaseProvider>
      ),
    })

    // #then
    await waitFor(() => expect(getRenewalRadar).toHaveBeenCalledWith(db, '2026-12-31', 30))
  })
})
