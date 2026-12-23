import { describe, it, expect, beforeEach } from 'vitest'
import { createTestD1, type TestD1 } from '../test-d1.js'
import {
  MAX_CALLS_PER_DAY,
  addConnection,
  disconnect,
  listConnections,
  startCall,
  type NewConnection,
} from './connections.js'

const USER_ID = 'user-1'
const OTHER_USER_ID = 'user-2'
const NOW = new Date('2026-03-01T12:00:00.000Z')

let d1: TestD1

beforeEach(() => {
  d1 = createTestD1()
})

function connection(overrides: Partial<NewConnection> = {}): NewConnection {
  return {
    id: 'connection-1',
    userId: USER_ID,
    clientId: 'client-1',
    clientName: 'Example AI',
    redirectHost: 'ai.example.com',
    access: 'read',
    now: NOW,
    ...overrides,
  }
}

function daysAfter(days: number, extraMs = 0): Date {
  return new Date(NOW.getTime() + days * 24 * 60 * 60 * 1000 + extraMs)
}

async function setCalls(userId: string, day: string, calls: number): Promise<void> {
  await d1.db
    .prepare('INSERT INTO ai_usage (user_id, day, calls) VALUES (?, ?, ?)')
    .bind(userId, day, calls)
    .run()
}

async function callsOn(userId: string, day: string): Promise<number> {
  const row = await d1.db
    .prepare('SELECT calls FROM ai_usage WHERE user_id = ? AND day = ?')
    .bind(userId, day)
    .first<{ calls: number }>()
  return row?.calls ?? 0
}

async function listedIds(userId: string, now: Date = NOW): Promise<string[]> {
  return (await listConnections(d1.db, userId, now)).map((c) => c.id)
}

describe('addConnection', () => {
  it('records what the person approved', async () => {
    // #given
    const input = connection({ access: 'edit' })

    // #when
    await addConnection(d1.db, input)

    // #then
    expect(await listConnections(d1.db, USER_ID, NOW)).toEqual([
      {
        id: 'connection-1',
        client_name: 'Example AI',
        redirect_host: 'ai.example.com',
        access: 'edit',
        created_at: NOW.toISOString(),
        last_used_at: null,
      },
    ])
  })

  it('ends the earlier connection from the same app', async () => {
    // #given
    await addConnection(d1.db, connection())

    // #when
    await addConnection(d1.db, connection({ id: 'connection-2' }))

    // #then
    expect(await listedIds(USER_ID)).toEqual(['connection-2'])
    expect(await startCall(d1.db, USER_ID, 'connection-1', NOW)).toEqual({ status: 'disconnected' })
  })

  it('keeps both connections of an app whose ID is its web address', async () => {
    // #given
    const clientId = 'https://ai.example.com/client.json'
    await addConnection(d1.db, connection({ clientId }))

    // #when
    await addConnection(d1.db, connection({ id: 'connection-2', clientId }))

    // #then
    const calls = [
      await startCall(d1.db, USER_ID, 'connection-1', NOW),
      await startCall(d1.db, USER_ID, 'connection-2', NOW),
    ]
    expect(calls.map(({ status }) => status)).toEqual(['ok', 'ok'])
  })

  it("leaves another person's connection from the same app alone", async () => {
    // #given
    await addConnection(d1.db, connection({ id: 'theirs', userId: OTHER_USER_ID }))

    // #when
    await addConnection(d1.db, connection())

    // #then
    expect(await listedIds(OTHER_USER_ID)).toEqual(['theirs'])
  })
})

describe('listConnections', () => {
  it('lists the newest first', async () => {
    // #given
    await addConnection(d1.db, connection({ id: 'older' }))
    await addConnection(d1.db, connection({ id: 'newer', clientId: 'client-2', now: daysAfter(1) }))

    // #when
    const ids = await listedIds(USER_ID, daysAfter(2))

    // #then
    expect(ids).toEqual(['newer', 'older'])
  })

  it("does not list another person's connections", async () => {
    // #given
    await addConnection(d1.db, connection())

    // #when
    const ids = await listedIds(OTHER_USER_ID)

    // #then
    expect(ids).toEqual([])
  })

  it('does not list a connection unused for more than 90 days', async () => {
    // #given
    await addConnection(d1.db, connection())

    // #when
    const onDay90 = await listedIds(USER_ID, daysAfter(90))
    const later = await listedIds(USER_ID, daysAfter(90, 1))

    // #then
    expect([onDay90, later]).toEqual([['connection-1'], []])
  })
})

describe('disconnect', () => {
  it('ends the connection at once', async () => {
    // #given
    await addConnection(d1.db, connection())

    // #when
    const ended = await disconnect(d1.db, USER_ID, 'connection-1', NOW)

    // #then
    expect(ended).toBe(true)
    expect(await listedIds(USER_ID)).toEqual([])
    expect(await startCall(d1.db, USER_ID, 'connection-1', NOW)).toEqual({ status: 'disconnected' })
  })

  it("does not end another person's connection", async () => {
    // #given
    await addConnection(d1.db, connection())

    // #when
    const ended = await disconnect(d1.db, OTHER_USER_ID, 'connection-1', NOW)

    // #then
    expect(ended).toBe(false)
    expect(await listedIds(USER_ID)).toEqual(['connection-1'])
  })

  it('reports nothing ended the second time', async () => {
    // #given
    await addConnection(d1.db, connection())
    await disconnect(d1.db, USER_ID, 'connection-1', NOW)

    // #when
    const ended = await disconnect(d1.db, USER_ID, 'connection-1', NOW)

    // #then
    expect(ended).toBe(false)
  })

  it('reports nothing ended for a connection unused for more than 90 days', async () => {
    // #given
    await addConnection(d1.db, connection())

    // #when
    const ended = await disconnect(d1.db, USER_ID, 'connection-1', daysAfter(91))

    // #then
    expect(ended).toBe(false)
  })
})

describe('startCall', () => {
  it('allows a live connection and records when it was used', async () => {
    // #given
    await addConnection(d1.db, connection({ access: 'edit' }))

    // #when
    const result = await startCall(d1.db, USER_ID, 'connection-1', daysAfter(1))

    // #then
    const [listed] = await listConnections(d1.db, USER_ID, daysAfter(1))
    expect(result).toEqual({ status: 'ok', access: 'edit' })
    expect(listed.last_used_at).toBe(daysAfter(1).toISOString())
  })

  it("refuses another person's connection without counting", async () => {
    // #given
    await addConnection(d1.db, connection())

    // #when
    const result = await startCall(d1.db, OTHER_USER_ID, 'connection-1', NOW)

    // #then
    expect(result).toEqual({ status: 'disconnected' })
    expect(await callsOn(OTHER_USER_ID, '2026-03-01')).toBe(0)
  })

  it('refuses a disconnected connection without counting', async () => {
    // #given
    await addConnection(d1.db, connection())
    await disconnect(d1.db, USER_ID, 'connection-1', NOW)

    // #when
    await startCall(d1.db, USER_ID, 'connection-1', NOW)

    // #then
    expect(await callsOn(USER_ID, '2026-03-01')).toBe(0)
  })

  it('refuses a connection unused for more than 90 days', async () => {
    // #given
    await addConnection(d1.db, connection())

    // #when
    const result = await startCall(d1.db, USER_ID, 'connection-1', daysAfter(90, 1))

    // #then
    expect(result).toEqual({ status: 'disconnected' })
  })

  it('counts the 90 days from the last use', async () => {
    // #given
    await addConnection(d1.db, connection())
    await startCall(d1.db, USER_ID, 'connection-1', daysAfter(60))

    // #when
    const result = await startCall(d1.db, USER_ID, 'connection-1', daysAfter(150))

    // #then
    expect(result).toEqual({ status: 'ok', access: 'read' })
  })

  it('refuses call 5,001 of the day across all connections', async () => {
    // #given
    await addConnection(d1.db, connection())
    await addConnection(d1.db, connection({ id: 'connection-2', clientId: 'client-2' }))
    await setCalls(USER_ID, '2026-03-01', MAX_CALLS_PER_DAY - 1)

    // #when
    const last = await startCall(d1.db, USER_ID, 'connection-1', NOW)
    const over = await startCall(d1.db, USER_ID, 'connection-2', NOW)

    // #then
    expect([MAX_CALLS_PER_DAY, last.status, over.status]).toEqual([5000, 'ok', 'limit'])
    expect(await callsOn(USER_ID, '2026-03-01')).toBe(5000)
  })

  it('still says what a connection may do when the calls are used up', async () => {
    // #given
    await addConnection(d1.db, connection({ access: 'edit' }))
    await setCalls(USER_ID, '2026-03-01', MAX_CALLS_PER_DAY)

    // #then
    expect(await startCall(d1.db, USER_ID, 'connection-1', NOW)).toEqual({
      status: 'limit',
      access: 'edit',
    })
  })

  it('does not count a refused call as a use of the connection', async () => {
    // #given
    await addConnection(d1.db, connection())
    await setCalls(USER_ID, '2026-03-01', MAX_CALLS_PER_DAY)

    // #when
    await startCall(d1.db, USER_ID, 'connection-1', NOW)

    // #then
    const [{ last_used_at }] = await listConnections(d1.db, USER_ID, NOW)
    expect(last_used_at).toBeNull()
  })

  it('lets only one of two calls at once take the last place', async () => {
    // #given
    await addConnection(d1.db, connection())
    await setCalls(USER_ID, '2026-03-01', MAX_CALLS_PER_DAY - 1)

    // #when
    const results = await Promise.all([
      startCall(d1.db, USER_ID, 'connection-1', NOW),
      startCall(d1.db, USER_ID, 'connection-1', NOW),
    ])

    // #then
    expect(results.map((r) => r.status).sort()).toEqual(['limit', 'ok'])
  })

  it('starts the count again the next day', async () => {
    // #given
    await addConnection(d1.db, connection())
    await setCalls(USER_ID, '2026-03-01', MAX_CALLS_PER_DAY)

    // #when
    const result = await startCall(d1.db, USER_ID, 'connection-1', daysAfter(1))

    // #then
    expect(result).toEqual({ status: 'ok', access: 'read' })
  })
})
