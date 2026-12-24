import { vi } from 'vitest'
import { MAX_PUSH_ENTRIES } from '@pancakemaker/shared'
import { applyEntries } from '@pancakemaker/ledger/apply-entries'
import type { Database, DatabaseRow } from '@pancakemaker/ledger/interface'
import { runMigrations } from '@pancakemaker/ledger/migrations'
import {
  getUnsyncedEntries,
  logSyncEntry,
  markEntriesSynced,
  type SyncLogRow,
} from '@pancakemaker/ledger/queries'
import { LOCAL_USER_EMAIL, seedDefaultData } from '@pancakemaker/ledger/seed'
import type { SyncPullEntry } from '@pancakemaker/ledger/sync-entry'
import { createTestDatabase } from '@pancakemaker/ledger/test-db'
import { appendToLog, readLog, type LogEntry } from '../lib/sync-log.js'
import type { Person } from './ledger-copy.js'

export interface TestDevice {
  db: Database
  userId: string
  cursor: string | null
  readBefore?: Map<string, string> // how far it had read the log when it wrote each entry
}

const STARTING_TABLES = ['users', 'routes', 'categories', 'panels']

const COMPARED_TABLES = {
  routes: 'id',
  categories: 'id',
  panels: 'id',
  expenses: 'id',
  tags: 'id',
  expense_tags: 'expense_id, tag_id',
  expense_reviews: 'id',
  receipts: 'id',
}

export function testPerson(name: string): Person {
  return {
    id: `person-${name}`,
    email: `${name}@example.com`,
    base_currency: 'USD',
    created_at: '2026-01-01T00:00:00.000Z',
  }
}

// Timestamps decide which change wins, so changes a person makes in turn can't share one.
export function nextMoment(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 2))
}

export interface FailedEntry {
  kind: string // such as 'expense_tags create'
  id: string
}

/** The kinds of entries a case expects to fail, or a check of each one that failed. */
export type ExpectedFailures = string[] | ((entry: FailedEntry) => Promise<boolean>)

// applyEntries logs an entry that fails and goes on, which would hide a missing row.
export async function applyingEveryEntry<T>(
  work: () => Promise<T>,
  expectedFailures: ExpectedFailures = [],
): Promise<T> {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  try {
    const result = await work()
    const failed = log.mock.calls
      .filter(([message]) => String(message).startsWith('[sync] apply failed'))
      .map(([, table, action, id, error]) => ({ kind: `${table} ${action}`, id, error }))
    const isExpected = await Promise.all(
      failed.map((entry) =>
        Array.isArray(expectedFailures)
          ? expectedFailures.includes(entry.kind)
          : expectedFailures(entry),
      ),
    )
    const failures = failed.filter((_, index) => !isExpected[index])
    if (failures.length > 0) {
      const list = failures.map(({ kind, id, error }) => `${kind} ${id}: ${error}`).join('\n')
      throw new Error(`Entries failed to apply:\n${list}`)
    }
    return result
  } finally {
    log.mockRestore()
  }
}

export async function localDevice(): Promise<TestDevice> {
  const db = createTestDatabase()
  await runMigrations(db)
  const { userId } = await seedDefaultData(db, LOCAL_USER_EMAIL)
  return { db, userId, cursor: null }
}

// The first sign-in to an empty account: the device takes the account's ID, then logs the
// starting data it already had, after anything the person did before signing in.
export async function signInFirstDevice(
  d1: D1Database,
  device: TestDevice,
  person: Person,
): Promise<void> {
  const { db } = device
  await db.execute('PRAGMA foreign_keys=OFF')
  await db.execute('UPDATE users SET id = ?, email = ?', [person.id, person.email])
  for (const table of ['routes', 'tags', 'sync_log']) {
    await db.execute(`UPDATE ${table} SET user_id = ?`, [person.id])
  }
  await db.execute('PRAGMA foreign_keys=ON')
  device.userId = person.id
  for (const table of STARTING_TABLES) {
    const rows = await db.query<DatabaseRow & { id: string }>(
      `SELECT * FROM ${table} WHERE id NOT IN (
         SELECT record_id FROM sync_log WHERE table_name = ? AND action = 'create'
       )`,
      [table],
    )
    for (const row of rows) await logSyncEntry(db, person.id, table, row.id, 'create', row)
  }
  await syncDevice(d1, device)
}

export async function firstDevice(d1: D1Database, person: Person): Promise<TestDevice> {
  const device = await localDevice()
  await signInFirstDevice(d1, device, person)
  return device
}

// A device with nothing of its own signs in to an account that has a history.
export async function anotherDevice(
  d1: D1Database,
  person: Person,
  expectedFailures: ExpectedFailures = [],
): Promise<TestDevice> {
  const db = createTestDatabase()
  await runMigrations(db)
  await db.execute(
    'INSERT INTO users (id, email, base_currency, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
    [person.id, person.email, person.base_currency, person.created_at, person.created_at],
  )
  const history = await readWholeLog(d1, person)
  await db.transaction(async (tx) => {
    await applyingEveryEntry(() => applyEntries(tx, history, new Set()), expectedFailures)
  })
  return { db, userId: person.id, cursor: cursorAfter(history) }
}

export async function syncDevice(
  d1: D1Database,
  device: TestDevice,
  expectedFailures: ExpectedFailures = [],
): Promise<void> {
  await push(d1, device)
  for (;;) {
    const page = await readLog(d1, device.userId, device.cursor ? { cursor: device.cursor } : {})
    await applyingEveryEntry(
      () => applyEntries(device.db, page.entries, new Set()),
      expectedFailures,
    )
    device.cursor = cursorAfter(page.entries) ?? device.cursor
    if (!page.hasMore) return
  }
}

async function push(d1: D1Database, device: TestDevice): Promise<void> {
  const entries = (await getUnsyncedEntries(device.db)) as (SyncLogRow & LogEntry)[]
  for (const { id } of entries) device.readBefore?.set(id, device.cursor ?? '')
  for (let i = 0; i < entries.length; i += MAX_PUSH_ENTRIES) {
    const batch = entries.slice(i, i + MAX_PUSH_ENTRIES)
    await d1.batch(appendToLog(d1, device.userId, batch, new Date().toISOString()))
    await markEntriesSynced(
      device.db,
      batch.map((entry) => entry.id),
    )
  }
}

export const positionOf = ({ server_timestamp, id }: SyncPullEntry): string =>
  `${server_timestamp}|${id}`

function cursorAfter(entries: SyncPullEntry[]): string | null {
  const last = entries.at(-1)
  return last ? positionOf(last) : null
}

export async function readWholeLog(d1: D1Database, person: Person): Promise<SyncPullEntry[]> {
  const entries: SyncPullEntry[] = []
  for (;;) {
    const cursor = cursorAfter(entries)
    const page = await readLog(d1, person.id, cursor ? { cursor } : {})
    entries.push(...page.entries)
    if (!page.hasMore) return entries
  }
}

// A delete is logged without its time, and a charge past the end of its series is removed
// without being logged, so each device sets deleted_at and updated_at on those from its own
// clock. Everything else has to be the same everywhere.
export async function ledgerRows(
  db: Database,
  log: SyncPullEntry[],
): Promise<Record<string, DatabaseRow[]>> {
  const deletedRemotely = new Set<unknown>(
    log
      .filter((entry) => entry.table_name === 'expenses' && entry.action === 'delete')
      .map((entry) => entry.record_id),
  )
  const pastEnd = await db.query<{ id: string }>(
    `SELECT charge.id FROM expenses charge JOIN expenses original
     ON original.id = charge.source_expense_id AND charge.date > original.recurrence_end_date`,
  )
  const removedByOwnClock = new Set([...deletedRemotely, ...pastEnd.map((row) => row.id)])
  const tables: Record<string, DatabaseRow[]> = {}
  for (const [table, order] of Object.entries(COMPARED_TABLES)) {
    tables[table] = await db.query(`SELECT * FROM ${table} ORDER BY ${order}`)
  }
  tables.expenses = tables.expenses.map((row) =>
    row.deleted_at !== null && removedByOwnClock.has(row.id)
      ? { ...row, deleted_at: 'deleted', updated_at: 'deleted' }
      : row,
  )
  tables.users = await db.query('SELECT base_currency FROM users')
  return tables
}
