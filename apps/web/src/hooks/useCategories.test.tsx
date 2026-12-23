import { renderHook, act, waitFor } from '@testing-library/react'
import { describe, it, expect, beforeEach } from 'vitest'
import { useEffect, type ReactNode } from 'react'
import { DatabaseProvider } from '../db/DatabaseContext.js'
import { AppStateContext, type AppState } from './useAppState.js'
import { SyncProvider } from '../sync/SyncContext.js'
import { createTestDatabase } from '@pancakemaker/ledger/test-db'
import { runMigrations } from '@pancakemaker/ledger/migrations'
import { seedDefaultData } from '@pancakemaker/ledger/seed'
import { createExpense, getCategoriesByRoute, getPanelsByRoute } from '@pancakemaker/ledger/queries'
import { createReceipt, getReceipt } from '@pancakemaker/ledger/receipts'
import { useCategories } from './useCategories.js'
import type { Database } from '@pancakemaker/ledger/interface'

let db: Database
let routeId: string
let appState: AppState

function wrapper({ children }: { children: ReactNode }) {
  return (
    <DatabaseProvider database={db}>
      <AppStateContext.Provider value={appState}>
        <SyncProvider>{children}</SyncProvider>
      </AppStateContext.Provider>
    </DatabaseProvider>
  )
}

beforeEach(async () => {
  db = createTestDatabase()
  await runMigrations(db)
  const seed = await seedDefaultData(db, 'test@example.com')
  routeId = seed.personalRouteId
  appState = {
    userId: seed.userId,
    personalRouteId: seed.personalRouteId,
    businessRouteId: seed.businessRouteId,
    baseCurrency: 'USD',
  }
})

describe('useCategories', () => {
  it('loads seeded categories', async () => {
    const { result } = renderHook(() => useCategories(routeId), { wrapper })

    await act(async () => {
      await result.current.load()
    })

    expect(result.current.categories).toHaveLength(10)
    expect(result.current.categories[0].name).toBe('Health')
  })

  it('adds a category', async () => {
    const { result } = renderHook(() => useCategories(routeId), { wrapper })

    await act(async () => {
      await result.current.load()
    })

    await act(async () => {
      await result.current.add('Custom', '#abcdef', 10)
    })

    expect(result.current.categories).toHaveLength(11)
  })

  it('reaches other views as soon as it changes', async () => {
    // #given
    const { result } = renderHook(
      () => {
        const elsewhere = useCategories(routeId)
        const { load } = elsewhere
        useEffect(() => void load(), [load])
        return { edited: useCategories(routeId), elsewhere }
      },
      { wrapper },
    )
    const names = () => result.current.elsewhere.categories.map((c) => c.name)

    // #when
    await act(async () => {
      await result.current.edited.add('Pets', '#abcdef', 10)
    })

    // #then
    await waitFor(() => expect(names()).toContain('Pets'))
    const pets = result.current.elsewhere.categories.find((c) => c.name === 'Pets')!
    await act(async () => {
      await result.current.edited.update(pets.id, { name: 'Dogs' })
    })
    await waitFor(() => expect(names()).toContain('Dogs'))
    await act(async () => {
      await result.current.edited.remove(pets.id)
    })
    await waitFor(() => expect(names()).not.toContain('Dogs'))
  })

  it('updates a category', async () => {
    const { result } = renderHook(() => useCategories(routeId), { wrapper })

    await act(async () => {
      await result.current.load()
    })

    const catId = result.current.categories[0].id
    await act(async () => {
      await result.current.update(catId, { name: 'Wellness' })
    })

    expect(result.current.categories.find((c) => c.id === catId)!.name).toBe('Wellness')
  })

  it('removes a category', async () => {
    const { result } = renderHook(() => useCategories(routeId), { wrapper })

    await act(async () => {
      await result.current.load()
    })

    const catId = result.current.categories[0].id
    await act(async () => {
      await result.current.remove(catId)
    })

    expect(result.current.categories).toHaveLength(9)
  })

  it.each([
    ['removes receipts when a category is deleted with its expenses', false, true],
    ['keeps receipts when a category’s expenses are moved', true, false],
  ])('%s', async (_name, reassign, removed) => {
    // #given
    const [panel] = await getPanelsByRoute(db, routeId)
    const [category, other] = await getCategoriesByRoute(db, routeId)
    const expense = await createExpense(db, {
      panelId: panel.id,
      categoryId: category.id,
      amount: 1500,
      currency: 'USD',
      date: '2026-01-15',
    })
    const id = '11111111-1111-4111-8111-111111111111'
    await createReceipt(db, appState.userId, {
      id,
      expenseKey: expense.id,
      contentType: 'image/jpeg',
      byteSize: 100,
    })
    const { result } = renderHook(() => useCategories(routeId), { wrapper })

    // #when
    await act(async () => {
      await result.current.remove(category.id, reassign ? other.id : undefined)
    })

    // #then
    expect((await getReceipt(db, id))?.deleted_at !== null).toBe(removed)
  })

  it('keeps the category and its expenses when the delete cannot be queued for sync', async () => {
    // #given
    const [category] = await getCategoriesByRoute(db, routeId)
    await db.execute(
      "CREATE TRIGGER no_log BEFORE INSERT ON sync_log WHEN NEW.table_name = 'categories' BEGIN SELECT RAISE(ABORT, 'log failed'); END",
    )
    const { result } = renderHook(() => useCategories(routeId), { wrapper })

    // #when
    await act(async () => {
      await expect(result.current.remove(category.id)).rejects.toThrow('log failed')
    })

    // #then
    expect(await db.query('SELECT id FROM categories WHERE id = ?', [category.id])).toHaveLength(1)
  })
})
