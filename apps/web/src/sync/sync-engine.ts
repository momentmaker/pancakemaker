import { MAX_PUSH_ENTRIES } from '@pancakemaker/shared'
import type { Database } from '@pancakemaker/ledger/interface'
import {
  getUnsyncedEntries,
  markEntriesSynced,
  pruneOldSyncEntries,
} from '@pancakemaker/ledger/queries'
import {
  canSync,
  pushEntries,
  pullEntries,
  pullAllEntries,
  renewToken,
  isTokenDueForRenewal,
  getStoredToken,
  storeToken,
  clearToken,
  getStoredUserEmail,
  getStoredSyncCursor,
  storeSyncCursor,
  cursorAfter,
  isAfterCursor,
  hasSyncedHistory,
  markHistorySynced,
  RECOVERED_TABLES,
  type RecoveredTable,
  type SyncPullEntry,
} from './api-client.js'
import { applyEntries, applyRemoteEntry, yieldToMain } from '@pancakemaker/ledger/apply-entries'

export type SyncStatus = 'synced' | 'pending' | 'offline' | 'local' | 'error' | 'signed-out'

export interface SyncEngine {
  getStatus(): SyncStatus
  /** Resolves with whether it sent and received everything there was when it started. */
  sync(force?: boolean): Promise<boolean>
  start(): void
  stop(): void
  onStatusChange(listener: (status: SyncStatus) => void): () => void
  onDataReceived(listener: (tables: Set<string>) => void): () => void
  onSynced(listener: () => void): () => void
  onAttempted(listener: () => void): () => void
}

const MAX_CONSECUTIVE_FAILURES = 3
const SYNC_INTERVAL_MS = 60_000
const SYNC_CATCHUP_MS = 2_000
const BACKOFF_BASE_MS = 5_000

function storedCompoundCursor(): string | null {
  const stored = getStoredSyncCursor()
  return stored?.includes('|') ? stored : null
}

function statusWithoutToken(): SyncStatus {
  return getStoredUserEmail() ? 'signed-out' : 'local'
}

class SignedOutError extends Error {
  constructor() {
    super('The server no longer accepts this device’s sign-in')
    this.name = 'SignedOutError'
  }
}

function throwIfSignedOut(result: { success: false; status?: number }): void {
  if (result.status === 401) throw new SignedOutError()
}

// Of the expenses, older clients could only miss generated occurrences and their later changes.
function missedEntries(table: RecoveredTable, history: SyncPullEntry[]): SyncPullEntry[] {
  if (table !== 'expenses') return history
  const isGenerated = (entry: SyncPullEntry): boolean =>
    Boolean((JSON.parse(entry.payload) as { generated?: unknown }).generated)
  const occurrences = new Set(history.filter(isGenerated).map((entry) => entry.record_id))
  return history.filter((entry) => occurrences.has(entry.record_id))
}

export function createSyncEngine(db: Database): SyncEngine {
  let status: SyncStatus = !navigator.onLine
    ? 'offline'
    : getStoredToken()
      ? 'pending'
      : statusWithoutToken()
  let syncing = false
  let stopped = false
  let nextSync: Promise<boolean> | null = null
  let startNextSync: (() => void) | null = null
  let consecutiveFailures = 0
  let retryTimer: ReturnType<typeof setTimeout> | null = null
  const listeners = new Set<(status: SyncStatus) => void>()
  const dataListeners = new Set<(tables: Set<string>) => void>()
  const syncedListeners = new Set<() => void>()
  const attemptedListeners = new Set<() => void>()

  function setStatus(next: SyncStatus): void {
    if (next === status) return
    status = next
    for (const fn of listeners) fn(status)
  }

  async function renewIfDue(token: string): Promise<string> {
    if (!isTokenDueForRenewal()) return token
    const result = await renewToken()
    if (!result.success) {
      throwIfSignedOut(result)
      console.log('[sync] token renewal failed:', result.error)
      return token
    }
    if (getStoredToken() !== token) return token
    storeToken(result.data.token)
    return result.data.token
  }

  async function push(): Promise<boolean> {
    const entries = await getUnsyncedEntries(db)
    console.log('[sync] push: %d unsynced entries', entries.length)
    if (entries.length === 0) return true

    for (let i = 0; i < entries.length; i += MAX_PUSH_ENTRIES) {
      const batch = entries.slice(i, i + MAX_PUSH_ENTRIES)
      const result = await pushEntries(
        batch.map((e) => ({
          id: e.id,
          table_name: e.table_name,
          record_id: e.record_id,
          action: e.action,
          payload: e.payload,
          local_timestamp: e.local_timestamp,
        })),
      )

      if (!result.success) {
        throwIfSignedOut(result)
        console.log('[sync] push failed:', result.error)
        return false
      }

      await markEntriesSynced(
        db,
        batch.map((e) => e.id),
      )
    }
    try {
      await pruneOldSyncEntries(db)
    } catch {
      // non-critical cleanup
    }
    return true
  }

  async function recoverHistory(
    table: RecoveredTable,
    userId: string,
    through: string,
  ): Promise<boolean> {
    const history = await pullAllEntries({ table, through })
    if (!history.success) {
      throwIfSignedOut(history)
      console.log('[sync] %s history pull failed:', table, history.error)
      return false
    }
    const appliedTables = new Set<string>()
    const missed = missedEntries(table, history.data)
    if (missed.length > 0) {
      const records = new Set(missed.map((entry) => entry.record_id))
      await db.transaction(async (tx) => {
        await applyEntries(tx, missed, appliedTables)
        for (const entry of await getUnsyncedEntries(tx)) {
          const isAnotherExpense = table === 'expenses' && !records.has(entry.record_id)
          if (entry.table_name === table && !isAnotherExpense) await applyRemoteEntry(tx, entry)
        }
      })
    }
    markHistorySynced(table, userId)
    if (appliedTables.size > 0) for (const fn of dataListeners) fn(appliedTables)
    return true
  }

  async function pull(): Promise<boolean> {
    let cursor = storedCompoundCursor()
    const initialCursor = cursor
    const [user] = await db.query<{ id: string }>('SELECT id FROM users LIMIT 1')
    const behind = user ? RECOVERED_TABLES.filter((table) => !hasSyncedHistory(table, user.id)) : []
    if (cursor) {
      // Older clients advanced the ledger cursor past entries they couldn't apply.
      for (const table of behind) {
        if (!(await recoverHistory(table, user.id, cursor))) return false
      }
    }
    console.log('[sync] pull: cursor=%s', cursor)

    let result = await pullEntries(cursor)
    if (!result.success) {
      throwIfSignedOut(result)
      console.log('[sync] pull failed:', result.error)
      return false
    }

    let received = 0
    let applied = 0
    const appliedTables = new Set<string>()
    for (;;) {
      const { entries, has_more: hasMore } = result.data
      if (entries.length > 0 && !isAfterCursor(entries[0], cursor)) {
        console.log('[sync] pull: page starts at or before cursor %s, not applying it', cursor)
        return false
      }
      received += entries.length
      applied += await applyEntries(db, entries, appliedTables)

      const lastEntry = entries[entries.length - 1]
      const nextCursor = lastEntry ? cursorAfter(lastEntry) : cursor
      if (nextCursor && nextCursor !== cursor) storeSyncCursor(nextCursor)
      if (!hasMore || nextCursor === cursor) break

      cursor = nextCursor
      result = await pullEntries(cursor)
      if (!result.success) {
        throwIfSignedOut(result)
        console.log('[sync] pull failed:', result.error)
        return false
      }
    }

    console.log('[sync] pull: applied %d/%d entries', applied, received)

    if (applied > 0) {
      await yieldToMain()
      for (const fn of dataListeners) fn(appliedTables)
    }

    if (!initialCursor) for (const table of behind) markHistorySynced(table, user.id)
    return true
  }

  function clearRetryTimer(): void {
    if (retryTimer !== null) {
      clearTimeout(retryTimer)
      retryTimer = null
    }
  }

  function scheduleRetry(delayMs: number): void {
    clearRetryTimer()
    if (stopped) return
    retryTimer = setTimeout(() => {
      retryTimer = null
      sync()
    }, delayMs)
  }

  // The sync under way may already have pulled, and so miss what a forced one is for. One more
  // is enough for everyone who asks before it starts.
  function syncAfterThisOne(): Promise<boolean> {
    nextSync ??= new Promise<void>((resolve) => {
      startNextSync = resolve
    }).then(() => {
      nextSync = null
      return sync(true)
    })
    return nextSync
  }

  async function sync(force?: boolean): Promise<boolean> {
    if (stopped) return false
    if (syncing || nextSync) return force ? syncAfterThisOne() : false
    if (!navigator.onLine) {
      setStatus('offline')
      return false
    }
    const storedToken = getStoredToken()
    if (!storedToken) {
      setStatus(statusWithoutToken())
      return false
    }
    if (force) {
      consecutiveFailures = 0
      clearRetryTimer()
    }
    if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
      console.log(
        '[sync] circuit breaker open, skipping sync (%d consecutive failures)',
        consecutiveFailures,
      )
      setStatus('error')
      return false
    }

    syncing = true
    setStatus('pending')
    console.log('[sync] starting sync cycle')

    let cycleToken = storedToken
    let worked = false
    let completed = false
    try {
      cycleToken = await renewIfDue(cycleToken)
      const pushOk = await push()
      const pullOk = await pull()
      worked = pushOk && pullOk

      const remaining = await getUnsyncedEntries(db)
      if (!worked) {
        consecutiveFailures++
        if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
          setStatus('error')
        } else {
          setStatus(navigator.onLine ? 'pending' : 'offline')
          scheduleRetry(BACKOFF_BASE_MS * Math.pow(2, consecutiveFailures - 1))
        }
      } else if (remaining.length > 0) {
        consecutiveFailures = 0
        setStatus('pending')
        scheduleRetry(SYNC_CATCHUP_MS)
      } else {
        consecutiveFailures = 0
        setStatus('synced')
        completed = true
        scheduleRetry(SYNC_INTERVAL_MS)
      }
    } catch (err) {
      if (err instanceof SignedOutError) {
        if (getStoredToken() === cycleToken) {
          markSignedOut()
        } else {
          setStatus('pending')
          scheduleRetry(SYNC_CATCHUP_MS)
        }
        return false
      }
      consecutiveFailures++
      if (consecutiveFailures >= MAX_CONSECUTIVE_FAILURES) {
        setStatus('error')
      } else {
        setStatus(navigator.onLine ? 'pending' : 'offline')
        scheduleRetry(BACKOFF_BASE_MS * Math.pow(2, consecutiveFailures - 1))
      }
    } finally {
      syncing = false
      startNextSync?.()
      startNextSync = null
      for (const fn of attemptedListeners) fn()
    }
    if (completed) for (const fn of syncedListeners) fn()
    return worked
  }

  function markSignedOut(): void {
    console.log('[sync] the server rejected this device’s sign-in; signing out')
    clearToken()
    clearRetryTimer()
    setStatus(statusWithoutToken())
  }

  function handleStorageChange(): void {
    if (!navigator.onLine) return
    if (!getStoredToken()) {
      clearRetryTimer()
      setStatus(statusWithoutToken())
      return
    }
    if (status === 'signed-out' || status === 'local') {
      consecutiveFailures = 0
      setStatus('pending')
      scheduleRetry(SYNC_INTERVAL_MS)
    }
  }

  function handleOffline(): void {
    clearRetryTimer()
    setStatus('offline')
  }

  function handleOnline(): void {
    if (status === 'offline') {
      clearRetryTimer()
      if (getStoredToken()) {
        consecutiveFailures = 0
        setStatus('pending')
        void sync()
      } else {
        setStatus(statusWithoutToken())
      }
    }
  }

  function start(): void {
    stopped = false
    window.addEventListener('online', handleOnline)
    window.addEventListener('offline', handleOffline)
    window.addEventListener('storage', handleStorageChange)
    if (canSync()) void sync()
  }

  function stop(): void {
    stopped = true
    clearRetryTimer()
    window.removeEventListener('online', handleOnline)
    window.removeEventListener('offline', handleOffline)
    window.removeEventListener('storage', handleStorageChange)
  }

  function onStatusChange(listener: (s: SyncStatus) => void): () => void {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }

  function onDataReceived(listener: (tables: Set<string>) => void): () => void {
    dataListeners.add(listener)
    return () => dataListeners.delete(listener)
  }

  function onSynced(listener: () => void): () => void {
    syncedListeners.add(listener)
    return () => syncedListeners.delete(listener)
  }

  function onAttempted(listener: () => void): () => void {
    attemptedListeners.add(listener)
    return () => attemptedListeners.delete(listener)
  }

  return {
    getStatus: () => status,
    sync,
    start,
    stop,
    onStatusChange,
    onDataReceived,
    onSynced,
    onAttempted,
  }
}
