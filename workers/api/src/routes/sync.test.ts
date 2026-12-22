import { describe, it, expect, beforeEach, vi } from 'vitest'
import { sign } from 'hono/jwt'
import app from '../index.js'
import { MAX_PUSH_ENTRIES } from '@pancakemaker/shared'
import { createTestD1, type TestD1 } from '../test-d1.js'

const JWT_SECRET = 'test-secret-key-for-testing'
const USER_ID = 'user-1'

interface PullBody {
  entries: { id: string; payload: string; server_timestamp: string }[]
  has_more: boolean
}

let d1: TestD1

beforeEach(() => {
  d1 = createTestD1()
})

async function pull(query: string, user = USER_ID): Promise<PullBody> {
  const now = Math.floor(Date.now() / 1000)
  const jwt = await sign({ sub: user, iat: now, exp: now + 3600 }, JWT_SECRET)
  const res = await app.request(
    `/sync/pull?${query}`,
    { headers: { Authorization: `Bearer ${jwt}` } },
    { DB: d1.db, JWT_SECRET },
  )
  return res.json() as Promise<PullBody>
}

describe('GET /sync/pull with a cursor', () => {
  it('returns every entry exactly once when a page boundary falls inside a same-timestamp batch', async () => {
    // #given
    const ids = Array.from({ length: 1001 }, (_, i) => `e-${String(i).padStart(4, '0')}`)
    for (const id of ids) {
      d1.insertSyncEntry({ id, user_id: USER_ID, server_timestamp: '2026-03-01T00:00:00.000Z' })
    }

    // #when
    const first = await pull(`cursor=${encodeURIComponent('1970-01-01T00:00:00.000Z|')}`)
    const last = first.entries[first.entries.length - 1]
    const second = await pull(`cursor=${encodeURIComponent(`${last.server_timestamp}|${last.id}`)}`)

    // #then
    expect([...first.entries, ...second.entries].map((e) => e.id)).toEqual(ids)
  })

  it('starts at the cursor timestamp when the cursor has no id', async () => {
    // #given
    d1.insertSyncEntry({
      id: 'before',
      user_id: USER_ID,
      server_timestamp: '2026-03-01T00:00:00.000Z',
    })
    d1.insertSyncEntry({ id: 'at', user_id: USER_ID, server_timestamp: '2026-03-02T00:00:00.000Z' })
    d1.insertSyncEntry({
      id: 'after',
      user_id: USER_ID,
      server_timestamp: '2026-03-03T00:00:00.000Z',
    })

    // #when
    const body = await pull(`cursor=${encodeURIComponent('2026-03-02T00:00:00.000Z')}`)

    // #then
    expect(body.entries.map((e) => e.id)).toEqual(['at', 'after'])
  })
})

describe('GET /sync/pull with since', () => {
  it.each(['expense_reviews', 'receipts', 'expenses'])(
    'can fetch only the %s history of the signed-in account',
    async (table_name) => {
      const server_timestamp = '2026-03-02T00:00:00.000Z'
      d1.insertSyncEntry({ id: 'other', user_id: USER_ID, server_timestamp, table_name: 'panels' })
      d1.insertSyncEntry({
        id: 'wanted',
        user_id: USER_ID,
        server_timestamp,
        table_name,
      })
      d1.insertSyncEntry({
        id: 'other-account',
        user_id: 'user-2',
        server_timestamp,
        table_name,
      })

      const result = await pull(`table=${table_name}`)
      expect(result.entries.map((entry) => entry.id)).toEqual(['wanted'])
    },
  )

  it('excludes entries at the since timestamp', async () => {
    // #given
    d1.insertSyncEntry({ id: 'at', user_id: USER_ID, server_timestamp: '2026-03-02T00:00:00.000Z' })
    d1.insertSyncEntry({
      id: 'after',
      user_id: USER_ID,
      server_timestamp: '2026-03-03T00:00:00.000Z',
    })

    // #when
    const body = await pull(`since=${encodeURIComponent('2026-03-02T00:00:00.000Z')}`)

    // #then
    expect(body.entries.map((e) => e.id)).toEqual(['after'])
  })
})

describe('POST /sync/push', () => {
  const PAYLOAD_LIMIT = 64 * 1024

  function entry(id: string, payload: Record<string, unknown> = {}) {
    return {
      id,
      table_name: 'expenses',
      record_id: 'expense-1',
      action: 'update',
      payload: JSON.stringify({ id: 'expense-1', ...payload }),
      local_timestamp: '2026-03-01T00:00:00.000Z',
    }
  }

  async function push(
    entries: unknown[],
    { user = USER_ID, db = d1.db }: { user?: string; db?: D1Database } = {},
  ): Promise<Response> {
    const now = Math.floor(Date.now() / 1000)
    const jwt = await sign({ sub: user, iat: now, exp: now + 3600 }, JWT_SECRET)
    return app.request(
      '/sync/push',
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${jwt}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ entries }),
      },
      { DB: db, JWT_SECRET },
    )
  }

  const cursorAt = (entry: PullBody['entries'][number]): string =>
    `cursor=${encodeURIComponent(`${entry.server_timestamp}|${entry.id}`)}`

  it('rejects more entries than the shared per-request limit', async () => {
    // #when
    const res = await push(Array.from({ length: MAX_PUSH_ENTRIES + 1 }, (_, i) => entry(`e-${i}`)))

    // #then
    expect(res.status).toBe(400)
  })

  it('keeps a newer edit when an older entry is sent again', async () => {
    // #given
    await push([entry('1-phone', { amount: 100 })])
    await push([entry('2-laptop', { amount: 250 })])

    // #when
    const res = await push([entry('1-phone', { amount: 100 })])

    // #then
    const { entries } = await pull('')
    expect(res.status).toBe(200)
    expect(entries.map((e) => e.id)).toEqual(['1-phone', '2-laptop'])
  })

  it('leaves an entry with the account that sent it first', async () => {
    // #given
    await push([entry('shared-id', { amount: 100 })])

    // #when
    await push([entry('shared-id', { amount: 900 })], { user: 'user-2' })

    // #then
    expect((await pull('')).entries.map((e) => JSON.parse(e.payload).amount)).toEqual([100])
    expect((await pull('', 'user-2')).entries).toEqual([])
  })

  it('reaches a device that pulled while the push was still being saved', async () => {
    // #given
    let save!: () => void
    const saving = new Promise<void>((resolve) => (save = resolve))
    let reached!: () => void
    const waiting = new Promise<void>((resolve) => (reached = resolve))
    const slowDb = {
      prepare: (sql: string) => d1.db.prepare(sql),
      batch: async (statements: D1PreparedStatement[]) => {
        reached()
        await saving
        return d1.db.batch(statements)
      },
    } as unknown as D1Database
    const phonePush = push([entry('1-phone')], { db: slowDb })
    await waiting
    await push([entry('2-laptop')])
    const [laptopEntry] = (await pull('')).entries

    // #when
    save()
    await phonePush

    // #then
    expect((await pull(cursorAt(laptopEntry))).entries.map((e) => e.id)).toEqual(['1-phone'])
  })

  it('gives every entry in one push the same timestamp', async () => {
    // #when
    await push([entry('1'), entry('2'), entry('3')])

    // #then
    const { entries } = await pull('')
    expect(entries.map((e) => e.id)).toEqual(['1', '2', '3'])
    expect(new Set(entries.map((e) => e.server_timestamp)).size).toBe(1)
  })

  it('never dates a push at or before an entry the account already has', async () => {
    // #given
    d1.insertSyncEntry({
      id: 'z-ahead',
      user_id: USER_ID,
      server_timestamp: '2099-12-31T23:59:59.999Z',
    })

    // #when
    await push([entry('a-new')])

    // #then
    const { entries } = await pull('')
    expect(entries.map((e) => [e.id, e.server_timestamp])).toEqual([
      ['z-ahead', '2099-12-31T23:59:59.999Z'],
      ['a-new', '2100-01-01T00:00:00.000Z'],
    ])
  })

  it('answers with the timestamp the entries were saved with', async () => {
    // #given
    await push([entry('1')])
    await push([entry('2')])

    // #when
    const resent = (await (await push([entry('1')])).json()) as { server_timestamp: string }

    // #then
    expect(resent.server_timestamp).toBe((await pull('')).entries[0].server_timestamp)
  })

  it('refuses an entry over the size limit and saves nothing from that push', async () => {
    // #when
    const res = await push([entry('small'), entry('big', { note: 'x'.repeat(PAYLOAD_LIMIT) })])

    // #then
    expect(res.status).toBe(400)
    expect((await pull('')).entries).toEqual([])
  })

  it('accepts an entry just under the size limit', async () => {
    // #when
    const res = await push([entry('large', { note: 'x'.repeat(PAYLOAD_LIMIT - 500) })])

    // #then
    expect(res.status).toBe(200)
  })
})

describe('reading the sync history', () => {
  it.each(['', 'cursor=2026-03-01T00:00:00.000Z%7Ce-1', 'since=2026-03-01T00:00:00.000Z'])(
    'starts a pull at the position asked for (%s)',
    async (query) => {
      // #given
      const prepare = vi.spyOn(d1.db, 'prepare')
      await pull(query)
      const [pullSql] = prepare.mock.calls[0]
      const params = Array.from(pullSql.matchAll(/\?/g), () => 'x')

      // #when
      const { results } = await d1.db
        .prepare(`EXPLAIN QUERY PLAN ${pullSql}`)
        .bind(...params)
        .all<{ detail: string }>()

      // #then
      expect(results.map((step) => step.detail)).toEqual([
        expect.stringContaining('(user_id=? AND server_timestamp>?)'),
      ])
    },
  )
})
