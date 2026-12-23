import { describe, it, expect, beforeEach } from 'vitest'
import { createTestD1, type TestD1 } from '../test-d1.js'
import { appendToLog, readLog, type LogEntry } from './sync-log.js'

const USER_ID = 'user-1'
const NOW = '2026-03-01T00:00:00.000Z'

let d1: TestD1

beforeEach(() => {
  d1 = createTestD1()
})

function entry(id: string): LogEntry {
  return {
    id,
    table_name: 'expenses',
    record_id: 'expense-1',
    action: 'update',
    payload: JSON.stringify({ id: 'expense-1', merchant: 'Corner Cafe' }),
    local_timestamp: NOW,
  }
}

describe('readLog', () => {
  it('pages through more entries than fit in one read, in order and without repeats', async () => {
    // #given
    // The index can hide a missing ORDER BY, so rows without one come back reversed.
    await d1.db.prepare('PRAGMA reverse_unordered_selects = ON').bind().run()
    const ids = Array.from({ length: 1002 }, (_, i) => `e-${String(i).padStart(4, '0')}`)
    for (const id of [...ids].reverse()) {
      d1.insertSyncEntry({ id, user_id: USER_ID, server_timestamp: NOW })
    }

    // #when
    const first = await readLog(d1.db, USER_ID, {})
    const last = first.entries[first.entries.length - 1]
    const second = await readLog(d1.db, USER_ID, {
      cursor: `${last.server_timestamp}|${last.id}`,
    })

    // #then
    expect([first.entries.length, first.hasMore]).toEqual([1000, true])
    expect([second.entries.length, second.hasMore]).toEqual([2, false])
    expect([...first.entries, ...second.entries].map((e) => e.id)).toEqual(ids)
  })

  it.each([{}, { cursor: `${NOW}|` }, { since: '2026-01-01T00:00:00.000Z' }])(
    'never returns the entries of another person (%o)',
    async (position) => {
      // #given
      d1.insertSyncEntry({ id: 'mine', user_id: USER_ID, server_timestamp: NOW })
      d1.insertSyncEntry({ id: 'theirs', user_id: 'user-2', server_timestamp: NOW })

      // #when
      const page = await readLog(d1.db, USER_ID, position)

      // #then
      expect(page.entries.map((e) => e.id)).toEqual(['mine'])
    },
  )
})

describe('appendToLog', () => {
  it('stamps new entries later than every earlier one', async () => {
    // #given
    d1.insertSyncEntry({
      id: 'z-ahead',
      user_id: USER_ID,
      server_timestamp: '2099-12-31T23:59:59.999Z',
    })

    // #when
    await d1.db.batch(appendToLog(d1.db, USER_ID, [entry('a-new')], NOW))

    // #then
    const { entries } = await readLog(d1.db, USER_ID, {})
    expect(entries.map((e) => [e.id, e.server_timestamp])).toEqual([
      ['z-ahead', '2099-12-31T23:59:59.999Z'],
      ['a-new', '2100-01-01T00:00:00.000Z'],
    ])
  })
})
