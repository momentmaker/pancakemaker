import { renderHook, act, waitFor } from '@testing-library/react'
import { afterEach, describe, it, expect, vi } from 'vitest'
import type { ReactNode } from 'react'
import { DatabaseProvider } from '../db/DatabaseContext.js'
import { runMigrations } from '@pancakemaker/ledger/migrations'
import { saveNewExpense } from '@pancakemaker/ledger/save-expense'
import { seedDefaultData } from '@pancakemaker/ledger/seed'
import { createTestDatabase } from '@pancakemaker/ledger/test-db'
import { storeToken } from './api-client.js'
import { SyncProvider, useSync } from './SyncContext.js'
import { installFakeSyncServer } from './test-sync-server.js'

const db = createTestDatabase()

function wrapper({ children }: { children: ReactNode }) {
  return (
    <DatabaseProvider database={db}>
      <SyncProvider>{children}</SyncProvider>
    </DatabaseProvider>
  )
}

afterEach(() => {
  vi.restoreAllMocks()
  localStorage.clear()
})

describe('SyncProvider', () => {
  it('lets a local write refresh views that watch the changed tables', () => {
    // #given
    const { result } = renderHook(() => useSync(), { wrapper })
    const before = {
      data: result.current.dataVersion,
      expenses: result.current.tableVersions['expenses'] ?? 0,
    }

    // #when
    act(() => result.current.notifyLocalChange(['expenses']))

    // #then
    expect({
      data: result.current.dataVersion - before.data,
      expenses: (result.current.tableVersions['expenses'] ?? 0) - before.expenses,
    }).toEqual({ data: 1, expenses: 1 })
  })

  it.each([
    { name: 'after the first sync', failPullNumber: undefined },
    { name: 'when the first sync fails', failPullNumber: 1 },
  ])('adds recurring charges $name', async ({ failPullNumber }) => {
    // #given
    const signedIn = createTestDatabase()
    await runMigrations(signedIn)
    const { userId, personalRouteId } = await seedDefaultData(signedIn, 'user@example.com')
    const [place] = await signedIn.query<{ panel: string; category: string }>(
      `SELECT p.id AS panel, c.id AS category FROM panels p JOIN categories c ON c.route_id = p.route_id
       WHERE p.route_id = ? AND p.recurrence_type = 'annual' LIMIT 1`,
      [personalRouteId],
    )
    await saveNewExpense(signedIn, userId, {
      panelId: place.panel,
      categoryId: place.category,
      amount: 5000,
      currency: 'USD',
      date: `${new Date().getFullYear() - 1}-01-01`,
    })
    vi.spyOn(console, 'log').mockImplementation(() => {})
    installFakeSyncServer({ failPullNumber })
    storeToken('test-token')

    // #when
    const { result, unmount } = renderHook(() => useSync(), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <DatabaseProvider database={signedIn}>
          <SyncProvider>{children}</SyncProvider>
        </DatabaseProvider>
      ),
    })

    // #then
    await waitFor(async () => {
      const generated = await signedIn.query(
        'SELECT id FROM expenses WHERE source_expense_id IS NOT NULL',
      )
      expect(generated).toHaveLength(1)
      expect(result.current.tableVersions['expenses']).toBeGreaterThan(0)
    })
    unmount()
  })

  it.each([
    { name: 'synced', failPullNumber: undefined },
    { name: 'pending', failPullNumber: 2 },
  ])('tells who asks for a sync that it ended $name', async ({ name, failPullNumber }) => {
    // #given
    const signedIn = createTestDatabase()
    await runMigrations(signedIn)
    vi.spyOn(console, 'log').mockImplementation(() => {})
    installFakeSyncServer({ failPullNumber })
    storeToken('test-token')
    const { result, unmount } = renderHook(() => useSync(), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <DatabaseProvider database={signedIn}>
          <SyncProvider>{children}</SyncProvider>
        </DatabaseProvider>
      ),
    })
    await waitFor(() => expect(result.current.status).toBe('synced'))

    // #when
    let ended: string | undefined
    await act(async () => {
      ended = await result.current.forceSync()
    })

    // #then
    expect(ended).toBe(name)
    unmount()
  })
})
