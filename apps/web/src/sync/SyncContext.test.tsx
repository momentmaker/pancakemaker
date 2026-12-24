import { renderHook, act, waitFor } from '@testing-library/react'
import { afterEach, describe, it, expect, vi } from 'vitest'
import type { ReactNode } from 'react'
import { DatabaseProvider } from '../db/DatabaseContext.js'
import { runMigrations } from '@pancakemaker/ledger/migrations'
import {
  createExpense,
  createPanel,
  createUser,
  getCategoriesByRoute,
  logSyncEntry,
} from '@pancakemaker/ledger/queries'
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

  it('refreshes expenses when a charge gives way to the other one of its month', async () => {
    // #given
    const signedIn = createTestDatabase()
    await runMigrations(signedIn)
    const { personalRouteId } = await seedDefaultData(signedIn, 'user@example.com')
    const panel = await createPanel(signedIn, personalRouteId, 'Bills', 'USD', 9, 'monthly')
    const [category] = await getCategoriesByRoute(signedIn, personalRouteId)
    const thisMonth = new Date().toISOString().slice(0, 7)
    const add = async (date: string, day: number, sourceExpenseId?: string): Promise<string> => {
      const place = { panelId: panel.id, categoryId: category.id, sourceExpenseId }
      const values = { amount: 5000, currency: 'USD', date, recurrenceDay: day }
      return (await createExpense(signedIn, { ...place, ...values })).id
    }
    const first = await add('2020-01-20', 20)
    await add(`${thisMonth}-05`, 5, first)
    await add(`${thisMonth}-20`, 20, first)
    vi.spyOn(console, 'log').mockImplementation(() => {})
    installFakeSyncServer()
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
    await waitFor(() => expect(result.current.tableVersions['expenses']).toBeGreaterThan(0))
    unmount()
  })

  it.each([
    { expected: true, when: 'it worked' },
    { expected: false, when: 'it failed', failPullNumber: 2 },
    { expected: true, when: 'it worked, but something was added meanwhile', isAdding: true },
  ])('tells who asks for a sync $expected when $when', async (scenario) => {
    // #given
    const signedIn = createTestDatabase()
    await runMigrations(signedIn)
    const { id: userId } = await createUser(signedIn, 'user@example.com', 'USD')
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const server = installFakeSyncServer({ failPullNumber: scenario.failPullNumber })
    storeToken('test-token')
    const { result, unmount } = renderHook(() => useSync(), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <DatabaseProvider database={signedIn}>
          <SyncProvider>{children}</SyncProvider>
        </DatabaseProvider>
      ),
    })
    await waitFor(() => expect(result.current.status).toBe('synced'))
    server.onRequest = (path) => {
      if (scenario.isAdding && path === '/sync/pull')
        void logSyncEntry(signedIn, userId, 'categories', 'c1', 'delete', {})
    }

    // #when
    let isSynced: boolean | undefined
    await act(async () => {
      isSynced = await result.current.forceSync()
    })

    // #then
    expect(isSynced).toBe(scenario.expected)
    unmount()
  })
})
