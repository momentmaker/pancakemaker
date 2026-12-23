import { cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DatabaseProvider } from '../db/DatabaseContext.js'
import { upsertExchangeRates } from '@pancakemaker/ledger/queries'
import { getTestDb, setupTestDb } from '../test-utils.js'
import { useExchangeRates } from './useExchangeRates.js'

beforeEach(async () => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')))
  await setupTestDb()
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('useExchangeRates', () => {
  it('uses the newest saved rate while offline', async () => {
    // #given
    const { db } = getTestDb()
    await upsertExchangeRates(db, 'USD', '2026-01-05', { JPY: 100 })
    await upsertExchangeRates(db, 'USD', '2026-12-21', { JPY: 200 })

    // #when
    const { result } = renderHook(() => useExchangeRates('USD'), {
      wrapper: ({ children }) => <DatabaseProvider database={db}>{children}</DatabaseProvider>,
    })

    // #then
    await waitFor(() => expect(result.current.convert(20000, 'JPY')).toBe(100))
  })
})
