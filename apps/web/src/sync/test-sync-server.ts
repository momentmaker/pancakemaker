import { vi } from 'vitest'
import { MAX_PUSH_ENTRIES } from '@pancakemaker/shared'
import type { SyncPullEntry, SyncPushEntry } from './api-client.js'

export interface FakeSyncServer {
  entries: SyncPullEntry[]
  pullCursors: (string | null)[]
  reviewPullCursors: (string | null)[]
  renewals: number
  renewalStatus: number
  rejectedPaths: string[]
  onRequest?: (path: string) => void
}

interface FakeSyncServerOptions {
  pageSize?: number
  pushTimestamp?: string
  failPullNumber?: number
  failPullStatus?: number
}

function compareStrings(a: string, b: string): number {
  if (a < b) return -1
  if (a > b) return 1
  return 0
}

function splitCursor(cursor: string | null): [string, string] {
  if (cursor === null) return ['', '']
  const separator = cursor.lastIndexOf('|')
  if (separator === -1) return [cursor, '']
  return [cursor.slice(0, separator), cursor.slice(separator + 1)]
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status })
}

export function installFakeSyncServer(options: FakeSyncServerOptions = {}): FakeSyncServer {
  const pageSize = options.pageSize ?? 1000
  const server: FakeSyncServer = {
    entries: [],
    pullCursors: [],
    reviewPullCursors: [],
    renewals: 0,
    renewalStatus: 200,
    rejectedPaths: [],
  }

  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = new URL(String(input))
    server.onRequest?.(url.pathname)

    if (server.rejectedPaths.includes(url.pathname)) {
      return jsonResponse({ error: 'Invalid or expired token' }, 401)
    }

    if (url.pathname === '/auth/refresh') {
      server.renewals++
      if (server.renewalStatus !== 200) {
        return jsonResponse({ error: 'Renewal failed' }, server.renewalStatus)
      }
      return jsonResponse({ token: `renewed-token-${server.renewals}` })
    }

    if (url.pathname === '/sync/push') {
      const { entries } = JSON.parse(String(init?.body)) as { entries: SyncPushEntry[] }
      if (entries.length > MAX_PUSH_ENTRIES) {
        return jsonResponse({ error: `Maximum ${MAX_PUSH_ENTRIES} entries per push` }, 400)
      }
      const serverTimestamp = options.pushTimestamp ?? new Date().toISOString()
      for (const entry of entries) {
        server.entries.push({ ...entry, server_timestamp: serverTimestamp })
      }
      return jsonResponse({ ok: true, synced: entries.length, server_timestamp: serverTimestamp })
    }

    if (url.pathname === '/sync/pull') {
      const cursor = url.searchParams.get('cursor')
      const reviewsOnly = url.searchParams.get('table') === 'expense_reviews'
      const cursors = reviewsOnly ? server.reviewPullCursors : server.pullCursors
      cursors.push(cursor)
      if (server.pullCursors.length === options.failPullNumber) {
        return jsonResponse({ error: 'Server error' }, options.failPullStatus ?? 500)
      }
      const [timestamp, id] = splitCursor(cursor)
      const page = [...server.entries]
        .sort(
          (a, b) =>
            compareStrings(a.server_timestamp, b.server_timestamp) || compareStrings(a.id, b.id),
        )
        .filter(
          (e) => e.server_timestamp > timestamp || (e.server_timestamp === timestamp && e.id > id),
        )
        .filter((e) => !reviewsOnly || e.table_name === 'expense_reviews')
        .slice(0, pageSize)
      return jsonResponse({
        entries: page,
        server_timestamp: new Date().toISOString(),
        has_more: page.length === pageSize,
      })
    }

    return jsonResponse({ error: 'Not found' }, 404)
  })

  return server
}
