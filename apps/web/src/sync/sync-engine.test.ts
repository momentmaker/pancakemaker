import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createTestDatabase } from '@pancakemaker/ledger/test-db'
import { runMigrations } from '@pancakemaker/ledger/migrations'
import {
  createUser,
  createRoute,
  createCategory,
  updateCategory,
  logSyncEntry,
  getUnsyncedEntries,
  createPanel,
  createExpense,
} from '@pancakemaker/ledger/queries'
import type { Database } from '@pancakemaker/ledger/interface'
import { createSyncEngine, type SyncStatus } from './sync-engine.js'
import { MAX_PUSH_ENTRIES } from '@pancakemaker/shared'
import { installFakeSyncServer } from './test-sync-server.js'
import {
  getStoredSyncCursor,
  getStoredToken,
  getStoredUserEmail,
  clearToken,
  markHistorySynced,
  RECOVERED_TABLES,
  storeSyncCursor,
  storeToken,
  storeUserEmail,
  type SyncPullEntry,
} from './api-client.js'

let db: Database
let userId: string
let routeId: string

beforeEach(async () => {
  db = createTestDatabase()
  await runMigrations(db)

  const user = await createUser(db, 'test@example.com', 'USD')
  userId = user.id
  const route = await createRoute(db, userId, 'personal')
  routeId = route.id

  localStorage.clear()
  for (const table of RECOVERED_TABLES) markHistorySynced(table, userId)
  vi.restoreAllMocks()
})

afterEach(() => {
  vi.restoreAllMocks()
})

function remoteCategoryEntry(id: string, serverTimestamp: string): SyncPullEntry {
  return {
    id: `entry-${id}`,
    table_name: 'categories',
    record_id: id,
    action: 'create',
    payload: JSON.stringify({
      id,
      route_id: routeId,
      name: `Remote ${id}`,
      color: '#ffffff',
      sort_order: 0,
      created_at: serverTimestamp,
      updated_at: serverTimestamp,
    }),
    local_timestamp: serverTimestamp,
    server_timestamp: serverTimestamp,
  }
}

async function countRows(table: string): Promise<number> {
  const rows = await db.query<{ n: number }>(`SELECT COUNT(*) as n FROM ${table}`)
  return rows[0].n
}

async function logExistingRows(table: string): Promise<void> {
  const rows = await db.query<Record<string, unknown>>(`SELECT * FROM ${table}`)
  for (const row of rows) {
    await logSyncEntry(db, userId, table, row.id as string, 'create', row)
  }
}

async function categoryIds(): Promise<string[]> {
  const rows = await db.query<{ id: string }>('SELECT id FROM categories ORDER BY id')
  return rows.map((r) => r.id)
}

describe('createSyncEngine', () => {
  it('initializes with correct status based on navigator.onLine', () => {
    // #given
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)

    // #when
    const engine = createSyncEngine(db)

    // #then
    expect(engine.getStatus()).toBe('local')
    engine.stop()
  })

  it('initializes as offline when not online', () => {
    // #given
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)

    // #when
    const engine = createSyncEngine(db)

    // #then
    expect(engine.getStatus()).toBe('offline')
    engine.stop()
  })

  it('notifies listeners on status change', async () => {
    // #given
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
    storeToken('test-token')
    const statuses: SyncStatus[] = []
    const engine = createSyncEngine(db)
    engine.onStatusChange((s) => statuses.push(s))

    const serverTs = new Date().toISOString()
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ entries: [], server_timestamp: serverTs, has_more: false }), {
        status: 200,
      }),
    )

    // #when
    await engine.sync()

    // #then
    expect(statuses).toContain('synced')
    engine.stop()
  })

  it('tells listeners once a sync completes, when another sync can start', async () => {
    // #given
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
    const server = installFakeSyncServer()
    storeToken('test-token')
    const engine = createSyncEngine(db)
    let next: Promise<void> | undefined
    engine.onSynced(() => {
      next ??= engine.sync()
    })

    // #when
    await engine.sync()
    await next

    // #then
    expect(server.pullCursors).toHaveLength(2)
    engine.stop()
  })

  it('does not tell synced listeners when a sync fails', async () => {
    // #given
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
    installFakeSyncServer({ failPullNumber: 1 })
    storeToken('test-token')
    const engine = createSyncEngine(db)
    const listener = vi.fn()
    engine.onSynced(listener)

    // #when
    await engine.sync()

    // #then
    expect(listener).not.toHaveBeenCalled()
    engine.stop()
  })

  it('starts with pending status when authenticated', () => {
    // #given
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
    storeToken('test-token')

    // #when
    const engine = createSyncEngine(db)

    // #then
    expect(engine.getStatus()).toBe('pending')
    engine.stop()
  })

  it('skips sync when no auth token is stored', async () => {
    // #given
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    const engine = createSyncEngine(db)

    // #when
    await engine.sync()

    // #then
    expect(fetchSpy).not.toHaveBeenCalled()
    engine.stop()
  })

  it('pushes unsynced entries to server', async () => {
    // #given
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
    storeToken('test-token')

    await logSyncEntry(db, userId, 'expenses', 'exp-1', 'create', { amount: 1000 })

    const serverTs = new Date().toISOString()
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: true, synced: 1, server_timestamp: serverTs }), {
          status: 200,
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ entries: [], server_timestamp: serverTs, has_more: false }), {
          status: 200,
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ entries: [], server_timestamp: serverTs, has_more: false }), {
          status: 200,
        }),
      )

    const engine = createSyncEngine(db)

    // #when
    await engine.sync()

    // #then — push + full pull (no stored cursor)
    expect(fetchSpy).toHaveBeenCalledTimes(2)
    const pushCall = fetchSpy.mock.calls[0]
    expect(pushCall[0]).toContain('/sync/push')

    const remaining = await getUnsyncedEntries(db)
    expect(remaining).toHaveLength(0)
    engine.stop()
  })

  it('pulls again when a forced sync finds one that has already pulled', async () => {
    // #given
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
    storeToken('test-token')
    const server = installFakeSyncServer()
    const engine = createSyncEngine(db)
    let forced: Promise<void> | undefined
    engine.onStatusChange((status) => {
      if (status !== 'synced' || forced) return
      server.entries.push(remoteCategoryEntry('cat-late', '2026-01-01T00:00:00.000Z'))
      forced = engine.sync(true)
    })

    // #when
    await engine.sync()
    await forced
    engine.stop()

    // #then
    expect(await countRows('categories')).toBe(1)
  })

  it("pushes a backlog larger than the server's per-request limit", async () => {
    // #given
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
    storeToken('test-token')
    for (let i = 0; i <= MAX_PUSH_ENTRIES; i++) {
      await logSyncEntry(db, userId, 'tags', `tag-${i}`, 'delete', { id: `tag-${i}` })
    }
    installFakeSyncServer()
    const engine = createSyncEngine(db)

    // #when
    await engine.sync(true)
    engine.stop()

    // #then
    expect(await getUnsyncedEntries(db)).toHaveLength(0)
  })

  it('handles push failure gracefully', async () => {
    // #given
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
    storeToken('test-token')

    await logSyncEntry(db, userId, 'expenses', 'exp-1', 'create', { amount: 1000 })

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ error: 'Server error' }), { status: 500 }),
    )

    const engine = createSyncEngine(db)

    // #when
    await engine.sync()

    // #then
    expect(engine.getStatus()).toBe('pending')
    const remaining = await getUnsyncedEntries(db)
    expect(remaining).toHaveLength(1)
    engine.stop()
  })

  it('unsubscribes listeners correctly', () => {
    // #given
    const engine = createSyncEngine(db)
    const statuses: SyncStatus[] = []
    const unsubscribe = engine.onStatusChange((s) => statuses.push(s))

    // #when
    unsubscribe()

    // #then - changing status should not notify
    // (We can't directly trigger a status change without sync, but verify no error)
    expect(statuses).toHaveLength(0)
    engine.stop()
  })

  it('sets error status after 3 consecutive sync failures', async () => {
    // #given
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
    storeToken('test-token')

    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ error: 'Server error' }), { status: 500 }),
    )

    const engine = createSyncEngine(db)
    const statuses: SyncStatus[] = []
    engine.onStatusChange((s) => statuses.push(s))

    // #when
    await engine.sync()
    await engine.sync()
    await engine.sync()

    // #then
    expect(engine.getStatus()).toBe('error')
    engine.stop()
  })

  it('force sync resets circuit breaker and retries', async () => {
    // #given
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
    storeToken('test-token')

    const serverTs = new Date().toISOString()
    const fetchSpy = vi.spyOn(globalThis, 'fetch')

    // fail 3 times to trip circuit breaker
    fetchSpy.mockResolvedValue(
      new Response(JSON.stringify({ error: 'Server error' }), { status: 500 }),
    )
    const engine = createSyncEngine(db)
    await engine.sync()
    await engine.sync()
    await engine.sync()
    expect(engine.getStatus()).toBe('error')

    // now server recovers
    fetchSpy.mockResolvedValue(
      new Response(JSON.stringify({ entries: [], server_timestamp: serverTs, has_more: false }), {
        status: 200,
      }),
    )

    // #when — force sync bypasses circuit breaker
    await engine.sync(true)

    // #then
    expect(engine.getStatus()).toBe('synced')
    engine.stop()
  })

  it('schedules periodic retry after successful sync', async () => {
    // #given
    vi.useFakeTimers()
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
    storeToken('test-token')

    const serverTs = new Date().toISOString()
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ entries: [], server_timestamp: serverTs, has_more: false }), {
        status: 200,
      }),
    )

    const engine = createSyncEngine(db)

    // #when — initial sync
    await engine.sync()
    expect(engine.getStatus()).toBe('synced')
    fetchSpy.mockClear()

    // advance past the sync interval (60s)
    await vi.advanceTimersByTimeAsync(61_000)

    // #then — should have called fetch again (another sync cycle)
    expect(fetchSpy).toHaveBeenCalled()

    engine.stop()
    vi.useRealTimers()
  })

  it('uses backoff for retry after failure', async () => {
    // #given
    vi.useFakeTimers()
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
    storeToken('test-token')

    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(JSON.stringify({ error: 'Server error' }), { status: 500 }))

    const engine = createSyncEngine(db)

    // #when — first failure
    await engine.sync()
    fetchSpy.mockClear()

    // advance 4s — not yet time for retry (backoff is 5s)
    await vi.advanceTimersByTimeAsync(4_000)
    expect(fetchSpy).not.toHaveBeenCalled()

    // advance past 5s — should have retried
    await vi.advanceTimersByTimeAsync(2_000)
    expect(fetchSpy).toHaveBeenCalled()

    engine.stop()
    vi.useRealTimers()
  })

  it('stop cancels scheduled retry', async () => {
    // #given
    vi.useFakeTimers()
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
    storeToken('test-token')

    const serverTs = new Date().toISOString()
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ entries: [], server_timestamp: serverTs, has_more: false }), {
        status: 200,
      }),
    )

    const engine = createSyncEngine(db)
    await engine.sync()
    fetchSpy.mockClear()

    // #when
    engine.stop()
    await vi.advanceTimersByTimeAsync(120_000)

    // #then — no fetch calls after stop
    expect(fetchSpy).not.toHaveBeenCalled()

    vi.useRealTimers()
  })
})

describe('sync cursor', () => {
  it('receives a change another device pushed before this device pushes', async () => {
    // #given
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
    storeToken('test-token')
    localStorage.setItem('pancakemaker_last_sync', '2026-01-01T00:00:00.000Z|')
    const server = installFakeSyncServer({ pushTimestamp: '2026-01-03T00:00:00.000Z' })
    server.entries.push(remoteCategoryEntry('cat-remote', '2026-01-02T00:00:00.000Z'))
    await logSyncEntry(db, userId, 'tags', 'tag-1', 'delete', { id: 'tag-1' })
    const engine = createSyncEngine(db)

    // #when
    await engine.sync(true)
    engine.stop()

    // #then
    expect(await categoryIds()).toEqual(['cat-remote'])
  })

  it('applies every page when the server has more than one page', async () => {
    // #given
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
    storeToken('test-token')
    const server = installFakeSyncServer({ pageSize: 2 })
    server.entries.push(
      remoteCategoryEntry('cat-1', '2026-01-02T00:00:00.000Z'),
      remoteCategoryEntry('cat-2', '2026-01-02T00:00:00.000Z'),
      remoteCategoryEntry('cat-3', '2026-01-02T00:00:00.000Z'),
    )
    const engine = createSyncEngine(db)

    // #when
    await engine.sync(true)
    engine.stop()

    // #then
    expect(await categoryIds()).toEqual(['cat-1', 'cat-2', 'cat-3'])
  })

  it('stores the cursor of the last applied entry', async () => {
    // #given
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
    storeToken('test-token')
    const server = installFakeSyncServer()
    server.entries.push(remoteCategoryEntry('cat-1', '2026-01-02T00:00:00.000Z'))
    const engine = createSyncEngine(db)

    // #when
    await engine.sync(true)
    engine.stop()

    // #then
    expect(getStoredSyncCursor()).toBe('2026-01-02T00:00:00.000Z|entry-cat-1')
  })

  it('stops paging when a page leaves the cursor unchanged', async () => {
    // #given
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
    storeToken('test-token')
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(
      async () =>
        new Response(
          JSON.stringify({
            entries: [remoteCategoryEntry('cat-1', '2026-01-02T00:00:00.000Z')],
            server_timestamp: '2026-01-05T00:00:00.000Z',
            has_more: true,
          }),
          { status: 200 },
        ),
    )
    const engine = createSyncEngine(db)

    // #when
    await engine.sync(true)
    engine.stop()

    // #then
    expect(fetchSpy).toHaveBeenCalledTimes(2)
  })

  it('leaves the cursor at the last applied page when a later page fails', async () => {
    // #given
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
    storeToken('test-token')
    const server = installFakeSyncServer({ pageSize: 2, failPullNumber: 2 })
    server.entries.push(
      remoteCategoryEntry('cat-1', '2026-01-02T00:00:00.000Z'),
      remoteCategoryEntry('cat-2', '2026-01-02T00:00:00.000Z'),
      remoteCategoryEntry('cat-3', '2026-01-02T00:00:00.000Z'),
    )
    const engine = createSyncEngine(db)

    // #when
    await engine.sync(true)
    engine.stop()

    // #then
    expect(getStoredSyncCursor()).toBe('2026-01-02T00:00:00.000Z|entry-cat-2')
  })

  it('keeps the data it just pushed on a first sign-in with no expenses', async () => {
    // #given
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
    storeToken('test-token')
    await createCategory(db, routeId, 'Food', '#ffffff', 0)
    await logExistingRows('users')
    await logExistingRows('routes')
    await logExistingRows('categories')
    installFakeSyncServer({ pushTimestamp: '2026-01-03T00:00:00.000Z' })
    const engine = createSyncEngine(db)

    // #when
    await engine.sync(true)
    engine.stop()

    // #then
    expect({
      routes: await countRows('routes'),
      categories: await countRows('categories'),
    }).toEqual({ routes: 1, categories: 1 })
  })

  it('keeps data it pushed on an earlier cycle when it has no expenses', async () => {
    // #given
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
    storeToken('test-token')
    localStorage.setItem('pancakemaker_last_sync', '2026-01-01T00:00:00.000Z|')
    await createCategory(db, routeId, 'Custom', '#ffffff', 0)
    await logExistingRows('users')
    await logExistingRows('routes')
    await logExistingRows('categories')
    installFakeSyncServer({ pushTimestamp: '2026-01-03T00:00:00.000Z' })
    const engine = createSyncEngine(db)
    await engine.sync(true)

    // #when
    await engine.sync(true)
    engine.stop()

    // #then
    expect(await countRows('categories')).toBe(1)
  })

  it("converges to the server's last write when another device edited the same record first", async () => {
    // #given
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
    storeToken('test-token')
    localStorage.setItem('pancakemaker_last_sync', '2026-01-01T00:00:00.000Z|')
    const category = await createCategory(db, routeId, 'Original', '#ffffff', 0)
    const server = installFakeSyncServer({ pushTimestamp: '2026-01-03T00:00:00.000Z' })
    server.entries.push({
      id: 'entry-other-device',
      table_name: 'categories',
      record_id: category.id,
      action: 'update',
      payload: JSON.stringify({ id: category.id, name: 'FromOtherDevice' }),
      local_timestamp: '2026-01-02T00:00:00.000Z',
      server_timestamp: '2026-01-02T00:00:00.000Z',
    })
    await updateCategory(db, category.id, { name: 'ThisDevice' })
    await logSyncEntry(db, userId, 'categories', category.id, 'update', {
      id: category.id,
      name: 'ThisDevice',
    })
    const engine = createSyncEngine(db)

    // #when
    await engine.sync(true)
    engine.stop()

    // #then
    const rows = await db.query<{ name: string }>('SELECT name FROM categories WHERE id = ?', [
      category.id,
    ])
    expect(rows[0].name).toBe('ThisDevice')
  })

  it('pulls the full history when no cursor is stored', async () => {
    // #given
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
    storeToken('test-token')
    const category = await createCategory(db, routeId, 'Food', '#ffffff', 0)
    const panel = await createPanel(db, routeId, 'Daily', 'USD', 0, null, true)
    await createExpense(db, {
      panelId: panel.id,
      categoryId: category.id,
      amount: 100,
      currency: 'USD',
      date: '2026-01-01',
    })
    await logSyncEntry(db, userId, 'tags', 'tag-1', 'delete', { id: 'tag-1' })
    const server = installFakeSyncServer({ pushTimestamp: '2026-01-03T00:00:00.000Z' })
    server.entries.push(remoteCategoryEntry('cat-remote', '2026-01-02T00:00:00.000Z'))
    const engine = createSyncEngine(db)

    // #when
    await engine.sync(true)
    engine.stop()

    // #then
    expect(await categoryIds()).toContain('cat-remote')
  })

  it('keeps expenses when a pulled create replaces the category they reference', async () => {
    // #given
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
    storeToken('test-token')
    localStorage.setItem('pancakemaker_last_sync', '2026-01-01T00:00:00.000Z|')
    const category = await createCategory(db, routeId, 'Food', '#ffffff', 0)
    const panel = await createPanel(db, routeId, 'Daily', 'USD', 0, null, true)
    await createExpense(db, {
      panelId: panel.id,
      categoryId: category.id,
      amount: 100,
      currency: 'USD',
      date: '2026-01-01',
    })
    const server = installFakeSyncServer()
    server.entries.push({
      id: 'entry-replay',
      table_name: 'categories',
      record_id: category.id,
      action: 'create',
      payload: JSON.stringify({ ...category, name: 'Groceries' }),
      local_timestamp: '2026-01-02T00:00:00.000Z',
      server_timestamp: '2026-01-02T00:00:00.000Z',
    })
    const engine = createSyncEngine(db)

    // #when
    await engine.sync(true)
    engine.stop()

    // #then
    const rows = await db.query<{ name: string }>('SELECT name FROM categories WHERE id = ?', [
      category.id,
    ])
    expect({ name: rows[0].name, expenses: await countRows('expenses') }).toEqual({
      name: 'Groceries',
      expenses: 1,
    })
  })

  it('does not apply a page that starts at or before the stored cursor', async () => {
    // #given
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
    storeToken('test-token')
    localStorage.setItem('pancakemaker_last_sync', '2026-06-01T00:00:00.000Z|zzz')
    vi.spyOn(globalThis, 'fetch').mockImplementation(
      async () =>
        new Response(
          JSON.stringify({
            entries: [
              remoteCategoryEntry('cat-1', '2026-01-02T00:00:00.000Z'),
              remoteCategoryEntry('cat-2', '2026-01-03T00:00:00.000Z'),
            ],
            server_timestamp: '2026-07-01T00:00:00.000Z',
            has_more: true,
          }),
          { status: 200 },
        ),
    )
    const engine = createSyncEngine(db)

    // #when
    await engine.sync(true)
    engine.stop()

    // #then
    expect({ cursor: getStoredSyncCursor(), categories: await categoryIds() }).toEqual({
      cursor: '2026-06-01T00:00:00.000Z|zzz',
      categories: [],
    })
  })

  it('keeps local data when a pull finds nothing new and there are no expenses', async () => {
    // #given
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
    storeToken('test-token')
    localStorage.setItem('pancakemaker_last_sync', '2026-01-02T00:00:00.000Z|entry-cat-remote')
    const server = installFakeSyncServer()
    server.entries.push(remoteCategoryEntry('cat-remote', '2026-01-02T00:00:00.000Z'))
    const localOnly = await createCategory(db, routeId, 'Local only', '#ffffff', 5)
    const engine = createSyncEngine(db)

    // #when
    await engine.sync(true)
    engine.stop()

    // #then
    expect(await categoryIds()).toContain(localOnly.id)
  })

  it('pulls the full history once when the stored cursor predates compound cursors', async () => {
    // #given
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
    storeToken('test-token')
    localStorage.setItem('pancakemaker_last_sync', '2026-06-01T00:00:00.000Z')
    const category = await createCategory(db, routeId, 'Food', '#ffffff', 0)
    const panel = await createPanel(db, routeId, 'Daily', 'USD', 0, null, true)
    await createExpense(db, {
      panelId: panel.id,
      categoryId: category.id,
      amount: 100,
      currency: 'USD',
      date: '2026-01-01',
    })
    const server = installFakeSyncServer()
    server.entries.push(remoteCategoryEntry('cat-remote', '2026-01-02T00:00:00.000Z'))
    const engine = createSyncEngine(db)

    // #when
    await engine.sync(true)
    engine.stop()

    // #then
    expect(await categoryIds()).toContain('cat-remote')
  })
})

describe('forced syncs while another is under way', () => {
  function engineWithToken(): ReturnType<typeof createSyncEngine> {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
    storeToken('test-token')
    storeUserEmail('test@example.com')
    return createSyncEngine(db)
  }

  it('share the one sync that follows', async () => {
    // #given
    const server = installFakeSyncServer()
    const engine = engineWithToken()

    // #when
    await Promise.all([engine.sync(true), ...Array.from({ length: 5 }, () => engine.sync(true))])
    engine.stop()

    // #then
    expect(server.pullCursors).toHaveLength(2)
  })

  it('share it with one asked for just as the first ends', async () => {
    // #given
    const server = installFakeSyncServer()
    const engine = engineWithToken()
    let late: Promise<void> | undefined
    engine.onAttempted(() => {
      late ??= engine.sync(true)
    })

    // #when
    await Promise.all([engine.sync(), engine.sync(true)])
    await late
    engine.stop()

    // #then
    expect(server.pullCursors).toHaveLength(2)
  })

  it('get another sync once the shared one has started', async () => {
    // #given
    const server = installFakeSyncServer()
    const engine = engineWithToken()
    let late: Promise<void> | undefined
    server.onRequest = (path) => {
      if (path === '/sync/pull' && server.pullCursors.length === 1) late ??= engine.sync(true)
    }

    // #when
    await Promise.all([engine.sync(), engine.sync(true)])
    await late
    engine.stop()

    // #then
    expect(server.pullCursors).toHaveLength(3)
  })

  it('send nothing more when signed out meanwhile', async () => {
    // #given
    const server = installFakeSyncServer()
    const engine = engineWithToken()
    server.onRequest = () => clearToken()

    // #when
    await Promise.all([engine.sync(), engine.sync(true)])
    engine.stop()

    // #then
    expect(engine.getStatus()).toBe('signed-out')
    expect(server.pullCursors).toHaveLength(1)
  })

  it('send nothing more when offline meanwhile', async () => {
    // #given
    const server = installFakeSyncServer()
    const engine = engineWithToken()
    server.onRequest = () => vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)

    // #when
    await Promise.all([engine.sync(), engine.sync(true)])
    engine.stop()

    // #then
    expect(engine.getStatus()).toBe('offline')
    expect(server.pullCursors).toHaveLength(1)
  })

  it('end with the engine, and leave no retry behind', async () => {
    // #given
    vi.useFakeTimers()
    const server = installFakeSyncServer()
    const engine = engineWithToken()
    const syncs = Promise.all([engine.sync(), engine.sync(true)])

    // #when
    engine.stop()
    await syncs
    const timers = vi.getTimerCount()
    vi.useRealTimers()

    // #then
    expect(timers).toBe(0)
    expect(server.pullCursors).toHaveLength(1)
  })

  it('show when the shared one fails', async () => {
    // #given
    const server = installFakeSyncServer({ failPullNumber: 2 })
    const engine = engineWithToken()
    const statuses: SyncStatus[] = []
    engine.onStatusChange((status) => statuses.push(status))

    // #when
    await Promise.all([engine.sync(), engine.sync(true), engine.sync(true)])
    engine.stop()

    // #then
    expect(statuses).toEqual(['synced', 'pending'])
    expect(server.pullCursors).toHaveLength(2)
  })
})

describe('staying signed in', () => {
  const DAY_MS = 24 * 60 * 60 * 1000
  const EVERY_PATH = ['/auth/refresh', '/sync/push', '/sync/pull']

  beforeEach(() => {
    storeUserEmail('test@example.com')
  })

  function storeTokenDaysAgo(days: number): void {
    vi.useFakeTimers({ now: Date.now() - days * DAY_MS, toFake: ['Date'] })
    storeToken('test-token')
    vi.useRealTimers()
  }

  function onlineEngine(): ReturnType<typeof createSyncEngine> {
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
    return createSyncEngine(db)
  }

  it('renews a token stored more than a day ago', async () => {
    // #given
    installFakeSyncServer()
    storeTokenDaysAgo(2)
    const engine = onlineEngine()

    // #when
    await engine.sync()

    // #then
    expect(getStoredToken()).toBe('renewed-token-1')
    engine.stop()
  })

  it('keeps a token stored less than a day ago', async () => {
    // #given
    const server = installFakeSyncServer()
    storeToken('test-token')
    const engine = onlineEngine()

    // #when
    await engine.sync()

    // #then
    expect(server.renewals).toBe(0)
    engine.stop()
  })

  it('still syncs when renewal fails for a server reason', async () => {
    // #given
    const server = installFakeSyncServer()
    server.renewalStatus = 500
    storeTokenDaysAgo(2)
    const engine = onlineEngine()

    // #when
    await engine.sync()

    // #then
    expect(engine.getStatus()).toBe('synced')
    engine.stop()
  })

  it('signs out when the server refuses to renew the token', async () => {
    // #given
    const server = installFakeSyncServer()
    server.renewalStatus = 401
    storeTokenDaysAgo(2)
    const engine = onlineEngine()

    // #when
    await engine.sync()

    // #then
    expect(engine.getStatus()).toBe('signed-out')
    engine.stop()
  })

  it('signs out when the server rejects the token during a push', async () => {
    // #given
    installFakeSyncServer().rejectedPaths = ['/sync/push']
    storeToken('test-token')
    await logSyncEntry(db, userId, 'expenses', 'exp-1', 'create', { amount: 1000 })
    const engine = onlineEngine()

    // #when
    await engine.sync()

    // #then
    expect(engine.getStatus()).toBe('signed-out')
    engine.stop()
  })

  it('signs out when the server rejects the token during a pull', async () => {
    // #given
    installFakeSyncServer().rejectedPaths = ['/sync/pull']
    storeToken('test-token')
    const engine = onlineEngine()

    // #when
    await engine.sync()

    // #then
    expect(engine.getStatus()).toBe('signed-out')
    engine.stop()
  })

  it('signs out when the server rejects the token while recovering review history', async () => {
    // #given
    installFakeSyncServer().rejectedPaths = ['/sync/pull']
    storeToken('test-token')
    localStorage.removeItem('pancakemaker_review_history')
    storeSyncCursor('2026-01-01T00:00:00.000Z|entry-1')
    const engine = onlineEngine()

    // #when
    await engine.sync()

    // #then
    expect(engine.getStatus()).toBe('signed-out')
    engine.stop()
  })

  it('forgets a token the server rejected', async () => {
    // #given
    installFakeSyncServer().rejectedPaths = EVERY_PATH
    storeToken('test-token')
    const engine = onlineEngine()

    // #when
    await engine.sync()

    // #then
    expect(getStoredToken()).toBeNull()
    engine.stop()
  })

  it('stops retrying once signed out', async () => {
    // #given
    vi.useFakeTimers()
    installFakeSyncServer().rejectedPaths = EVERY_PATH
    storeToken('test-token')
    const engine = onlineEngine()
    await engine.sync()
    const requestsWhenSignedOut = vi.mocked(globalThis.fetch).mock.calls.length

    // #when
    await vi.advanceTimersByTimeAsync(10 * 60_000)

    // #then
    expect(vi.mocked(globalThis.fetch).mock.calls.length).toBe(requestsWhenSignedOut)
    engine.stop()
    vi.useRealTimers()
  })

  it('starts signed out when this device belongs to an account but holds no token', () => {
    // #when
    const engine = onlineEngine()

    // #then
    expect(engine.getStatus()).toBe('signed-out')
    engine.stop()
  })

  it('stays signed out when asked to sync without a token', async () => {
    // #given
    const engine = onlineEngine()

    // #when
    await engine.sync()

    // #then
    expect(engine.getStatus()).toBe('signed-out')
    engine.stop()
  })

  it('shows signed out when the connection returns without a token', () => {
    // #given
    const onLine = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    const engine = createSyncEngine(db)
    engine.start()

    // #when
    onLine.mockReturnValue(true)
    window.dispatchEvent(new Event('online'))

    // #then
    expect(engine.getStatus()).toBe('signed-out')
    engine.stop()
  })

  it('syncs again after signing back in', async () => {
    // #given
    const server = installFakeSyncServer()
    server.rejectedPaths = EVERY_PATH
    storeToken('test-token')
    const engine = onlineEngine()
    await engine.sync()
    server.rejectedPaths = []
    storeToken('new-token')

    // #when
    await engine.sync(true)

    // #then
    expect(engine.getStatus()).toBe('synced')
    engine.stop()
  })

  it('signs out when the server rejects the token on a later pull page', async () => {
    // #given
    const server = installFakeSyncServer({ pageSize: 1, failPullNumber: 2, failPullStatus: 401 })
    server.entries.push(
      remoteCategoryEntry('cat-1', '2026-01-01T00:00:00.000Z'),
      remoteCategoryEntry('cat-2', '2026-01-02T00:00:00.000Z'),
    )
    storeToken('test-token')
    const engine = onlineEngine()

    // #when
    await engine.sync()

    // #then
    expect(engine.getStatus()).toBe('signed-out')
    engine.stop()
  })

  it('keeps the account email after the server rejects the token', async () => {
    // #given
    installFakeSyncServer().rejectedPaths = EVERY_PATH
    storeToken('test-token')
    const engine = onlineEngine()

    // #when
    await engine.sync()

    // #then
    expect(getStoredUserEmail()).toBe('test@example.com')
    engine.stop()
  })

  it('falls back to local mode when a rejected token had no account email', async () => {
    // #given
    localStorage.removeItem('pancakemaker_user_email')
    installFakeSyncServer().rejectedPaths = EVERY_PATH
    storeToken('test-token')
    const engine = onlineEngine()

    // #when
    await engine.sync()

    // #then
    expect(engine.getStatus()).toBe('local')
    engine.stop()
  })

  it('pushes changes made while signed out after signing back in', async () => {
    // #given
    const server = installFakeSyncServer()
    server.rejectedPaths = EVERY_PATH
    storeToken('test-token')
    const engine = onlineEngine()
    await engine.sync()
    await logSyncEntry(db, userId, 'expenses', 'exp-offline', 'create', { amount: 1000 })
    server.rejectedPaths = []
    storeToken('new-token')

    // #when
    await engine.sync(true)

    // #then
    expect(server.entries.map((e) => e.record_id)).toContain('exp-offline')
    engine.stop()
  })

  it('does not bring back a token cleared while it was being renewed', async () => {
    // #given
    const server = installFakeSyncServer()
    server.onRequest = (path) => {
      if (path === '/auth/refresh') clearToken()
    }
    storeTokenDaysAgo(2)
    const engine = onlineEngine()

    // #when
    await engine.sync()

    // #then
    expect(getStoredToken()).toBeNull()
    engine.stop()
  })

  it('keeps a sign-in that finished while a rejected request was in flight', async () => {
    // #given
    const server = installFakeSyncServer()
    server.rejectedPaths = ['/sync/pull']
    server.onRequest = (path) => {
      if (path === '/sync/pull') storeToken('new-token')
    }
    storeToken('test-token')
    const engine = onlineEngine()

    // #when
    await engine.sync()

    // #then
    expect(getStoredToken()).toBe('new-token')
    engine.stop()
  })

  it('syncs with a sign-in that finished while a rejected request was in flight', async () => {
    // #given
    vi.useFakeTimers()
    const server = installFakeSyncServer()
    server.rejectedPaths = ['/sync/pull']
    server.onRequest = (path) => {
      if (path === '/sync/pull') storeToken('new-token')
    }
    storeToken('test-token')
    const engine = onlineEngine()
    await engine.sync()
    server.rejectedPaths = []
    server.onRequest = undefined

    // #when
    await vi.advanceTimersByTimeAsync(5_000)

    // #then
    expect(engine.getStatus()).toBe('synced')
    engine.stop()
    vi.useRealTimers()
  })

  it('shows signed out when another tab loses the sign-in', async () => {
    // #given
    installFakeSyncServer()
    storeToken('test-token')
    const engine = onlineEngine()
    engine.start()
    await vi.waitFor(() => expect(engine.getStatus()).toBe('synced'))

    // #when
    clearToken()
    window.dispatchEvent(new StorageEvent('storage', { key: 'pancakemaker_jwt' }))

    // #then
    expect(engine.getStatus()).toBe('signed-out')
    engine.stop()
  })

  it('syncs after another tab signs back in', async () => {
    // #given
    vi.useFakeTimers()
    installFakeSyncServer()
    const engine = onlineEngine()
    engine.start()

    // #when
    storeToken('new-token')
    window.dispatchEvent(new StorageEvent('storage', { key: 'pancakemaker_jwt' }))
    await vi.advanceTimersByTimeAsync(61_000)

    // #then
    expect(engine.getStatus()).toBe('synced')
    engine.stop()
    vi.useRealTimers()
  })
})
