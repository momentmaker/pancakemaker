import type { SyncPullEntry } from '@pancakemaker/ledger/sync-entry'

const TOKEN_KEY = 'pancakemaker_jwt'
const TOKEN_STORED_AT_KEY = 'pancakemaker_jwt_stored_at'
const TOKEN_RENEWAL_INTERVAL_MS = 24 * 60 * 60 * 1000
const SYNC_CURSOR_KEY = 'pancakemaker_last_sync'

export function getStoredToken(): string | null {
  return localStorage.getItem(TOKEN_KEY)
}

export function canSync(): boolean {
  return getStoredToken() !== null && navigator.onLine
}

export function storeToken(token: string): void {
  localStorage.setItem(TOKEN_KEY, token)
  localStorage.setItem(TOKEN_STORED_AT_KEY, String(Date.now()))
}

export function clearToken(): void {
  localStorage.removeItem(TOKEN_KEY)
  localStorage.removeItem(TOKEN_STORED_AT_KEY)
}

export function isTokenDueForRenewal(now: number = Date.now()): boolean {
  const storedAt = Number(localStorage.getItem(TOKEN_STORED_AT_KEY))
  if (!storedAt) return true
  const age = now - storedAt
  return age < 0 || age >= TOKEN_RENEWAL_INTERVAL_MS
}

const USER_EMAIL_KEY = 'pancakemaker_user_email'

export function getStoredUserEmail(): string | null {
  return localStorage.getItem(USER_EMAIL_KEY)
}

export function storeUserEmail(email: string): void {
  localStorage.setItem(USER_EMAIL_KEY, email)
}

export function clearUserEmail(): void {
  localStorage.removeItem(USER_EMAIL_KEY)
}

export function isSignedInAs(email: string): boolean {
  return getStoredToken() !== null && getStoredUserEmail() === email
}

export interface SignInSnapshot {
  token: string | null
  tokenStoredAt: string | null
  email: string | null
}

export function snapshotSignIn(): SignInSnapshot {
  return {
    token: localStorage.getItem(TOKEN_KEY),
    tokenStoredAt: localStorage.getItem(TOKEN_STORED_AT_KEY),
    email: localStorage.getItem(USER_EMAIL_KEY),
  }
}

function restoreItem(key: string, value: string | null): void {
  if (value === null) localStorage.removeItem(key)
  else localStorage.setItem(key, value)
}

export function restoreSignIn(snapshot: SignInSnapshot): void {
  restoreItem(TOKEN_KEY, snapshot.token)
  restoreItem(TOKEN_STORED_AT_KEY, snapshot.tokenStoredAt)
  restoreItem(USER_EMAIL_KEY, snapshot.email)
}

export const RECOVERED_TABLES = ['expenses', 'expense_reviews', 'receipts'] as const
export type RecoveredTable = (typeof RECOVERED_TABLES)[number]

const HISTORY_KEYS: Record<RecoveredTable, string> = {
  expenses: 'pancakemaker_occurrence_history',
  expense_reviews: 'pancakemaker_review_history',
  receipts: 'pancakemaker_receipt_history',
}

export function getStoredSyncCursor(): string | null {
  return localStorage.getItem(SYNC_CURSOR_KEY)
}

export function storeSyncCursor(timestamp: string): void {
  localStorage.setItem(SYNC_CURSOR_KEY, timestamp)
}

export function clearSyncCursor(): void {
  localStorage.removeItem(SYNC_CURSOR_KEY)
  for (const key of Object.values(HISTORY_KEYS)) localStorage.removeItem(key)
}

export function hasSyncedHistory(table: RecoveredTable, userId: string): boolean {
  return localStorage.getItem(HISTORY_KEYS[table]) === userId
}

export function markHistorySynced(table: RecoveredTable, userId: string): void {
  localStorage.setItem(HISTORY_KEYS[table], userId)
}

export interface SyncPushEntry {
  id: string
  table_name: string
  record_id: string
  action: string
  payload: string
  local_timestamp: string
}

export type { SyncPullEntry }

interface PushResult {
  ok: true
  synced: number
  server_timestamp: string
}

interface PullResult {
  entries: SyncPullEntry[]
  server_timestamp: string
  has_more: boolean
}

export type ApiResult<T> =
  | { success: true; data: T }
  | { success: false; error: string; code?: string; status?: number }

export const EMAIL_NOT_CONFIGURED = 'email_not_configured'

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:8787'

function getApiUrl(): string {
  return API_URL
}

async function authorizedFetch(path: string, options: RequestInit): Promise<ApiResult<Response>> {
  const token = getStoredToken()
  if (!token) return { success: false, error: 'Not authenticated' }
  try {
    const res = await fetch(`${getApiUrl()}${path}`, {
      ...options,
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
        ...options.headers,
      },
    })
    if (res.ok) return { success: true, data: res }
    const body = (await res.json().catch(() => ({}))) as { error?: string; code?: string }
    return {
      success: false,
      error: body.error ?? `HTTP ${res.status}`,
      code: body.code,
      status: res.status,
    }
  } catch {
    return { success: false, error: 'Network error' }
  }
}

async function readBody<T>(
  path: string,
  options: RequestInit,
  read: (res: Response) => Promise<T>,
): Promise<ApiResult<T>> {
  const result = await authorizedFetch(path, options)
  if (!result.success) return result
  try {
    return { success: true, data: await read(result.data) }
  } catch {
    return { success: false, error: 'Network error' }
  }
}

export function apiRequest<T>(path: string, options: RequestInit = {}): Promise<ApiResult<T>> {
  return readBody(path, options, (res) => res.json() as Promise<T>)
}

export function apiDownload(path: string, signal?: AbortSignal): Promise<ApiResult<Blob>> {
  return readBody(path, { signal }, (res) => res.blob())
}

export async function pushEntries(entries: SyncPushEntry[]): Promise<ApiResult<PushResult>> {
  return apiRequest<PushResult>('/sync/push', {
    method: 'POST',
    body: JSON.stringify({ entries }),
  })
}

export function cursorAfter(entry: Pick<SyncPullEntry, 'server_timestamp' | 'id'>): string {
  return `${entry.server_timestamp}|${entry.id}`
}

export function isAfterCursor(
  entry: Pick<SyncPullEntry, 'server_timestamp' | 'id'>,
  cursor: string | null,
): boolean {
  if (!cursor) return true
  const separator = cursor.lastIndexOf('|')
  const timestamp = separator === -1 ? cursor : cursor.slice(0, separator)
  const id = separator === -1 ? '' : cursor.slice(separator + 1)
  return (
    entry.server_timestamp > timestamp || (entry.server_timestamp === timestamp && entry.id > id)
  )
}

export async function pullEntries(
  cursor?: string | null,
  table?: RecoveredTable,
): Promise<ApiResult<PullResult>> {
  const params = new URLSearchParams()
  if (cursor) params.set('cursor', cursor)
  if (table) params.set('table', table)
  const query = params.toString()
  return apiRequest<PullResult>(`/sync/pull${query ? `?${query}` : ''}`)
}

export async function pullAllEntries(history?: {
  table: RecoveredTable
  through: string
}): Promise<ApiResult<SyncPullEntry[]>> {
  const entries: SyncPullEntry[] = []
  let cursor: string | null = null
  for (;;) {
    const result = await pullEntries(cursor, history?.table)
    if (!result.success) return result

    const page = result.data.entries
    if (page.length > 0 && !isAfterCursor(page[0], cursor)) {
      return { success: false, error: 'Server returned entries at or before the cursor' }
    }
    for (const entry of page) {
      if (history && isAfterCursor(entry, history.through)) return { success: true, data: entries }
      if (!history || entry.table_name === history.table) entries.push(entry)
    }

    const lastEntry = page[page.length - 1]
    if (!result.data.has_more || !lastEntry) return { success: true, data: entries }
    cursor = cursorAfter(lastEntry)
  }
}

interface VerifyResult {
  token: string
  user: { id: string; email: string; baseCurrency: string }
}

export async function requestMagicLink(email: string): Promise<ApiResult<{ ok: true }>> {
  try {
    const res = await fetch(`${getApiUrl()}/auth/magic-link`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email }),
    })

    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string; code?: string }
      return { success: false, error: body.error ?? `HTTP ${res.status}`, code: body.code }
    }

    const data = (await res.json()) as { ok: true }
    return { success: true, data }
  } catch {
    return { success: false, error: 'Network error' }
  }
}

export async function verifyCode(email: string, code: string): Promise<ApiResult<VerifyResult>> {
  try {
    const res = await fetch(`${getApiUrl()}/auth/verify-code`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, code }),
    })

    if (!res.ok) {
      const body = await res.json().catch(() => ({}))
      return { success: false, error: (body as { error?: string }).error ?? `HTTP ${res.status}` }
    }

    const data = (await res.json()) as VerifyResult
    return { success: true, data }
  } catch {
    return { success: false, error: 'Network error' }
  }
}

export async function verifyToken(token: string): Promise<ApiResult<VerifyResult>> {
  try {
    const res = await fetch(`${getApiUrl()}/auth/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token }),
    })

    if (!res.ok) {
      const body = await res.json().catch(() => ({}))
      return { success: false, error: (body as { error?: string }).error ?? `HTTP ${res.status}` }
    }

    const data = (await res.json()) as VerifyResult
    return { success: true, data }
  } catch {
    return { success: false, error: 'Network error' }
  }
}

export interface DeviceCode {
  email: string
  code: string
  expiresAt: string
}

export async function createDeviceCode(): Promise<ApiResult<DeviceCode>> {
  return apiRequest<DeviceCode>('/auth/device-code', { method: 'POST' })
}

export async function renewToken(): Promise<ApiResult<{ token: string }>> {
  return apiRequest<{ token: string }>('/auth/refresh', { method: 'POST' })
}
