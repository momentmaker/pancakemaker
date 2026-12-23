import { applyEntries } from '@pancakemaker/ledger/apply-entries'
import type { Database } from '@pancakemaker/ledger/interface'
import { runMigrations } from '@pancakemaker/ledger/migrations'
import { removeChargesOfStoppedSeries } from '@pancakemaker/ledger/recurring-generator'
import type { SyncPullEntry } from '@pancakemaker/ledger/sync-entry'
import { readLog, type LogPage } from '../lib/sync-log.js'

// Raise this when a change to the shared rules would give an existing copy different rows.
const COPY_VERSION = '1'

export interface Person {
  id: string
  email: string
  base_currency: string
  created_at: string
}

export type ReadLogPage = (cursor: string | null) => Promise<LogPage>

export class CopyOutOfDateError extends Error {
  constructor() {
    super('This copy was made by another version of the shared rules')
    this.name = 'CopyOutOfDateError'
  }
}

export function logReader(db: D1Database, personId: string): ReadLogPage {
  return (cursor) => readLog(db, personId, cursor ? { cursor } : {})
}

async function readState(db: Database, key: string): Promise<string | null> {
  const [row] = await db.query<{ value: string }>('SELECT value FROM copy_state WHERE key = ?', [
    key,
  ])
  return row?.value ?? null
}

async function writeState(db: Database, key: string, value: string): Promise<void> {
  await db.execute('INSERT OR REPLACE INTO copy_state (key, value) VALUES (?, ?)', [key, value])
}

async function readNewEntries(
  readPage: ReadLogPage,
  start: string | null,
): Promise<{ entries: SyncPullEntry[]; cursor: string | null }> {
  let cursor = start
  const entries: SyncPullEntry[] = []
  for (;;) {
    const page = await readPage(cursor)
    entries.push(...page.entries)
    const last = page.entries.at(-1)
    if (last) cursor = `${last.server_timestamp}|${last.id}`
    if (!page.hasMore) return { entries, cursor }
  }
}

export async function refreshCopy(
  db: Database,
  person: Person,
  readPage: ReadLogPage,
): Promise<void> {
  await runMigrations(db)
  await db.execute('CREATE TABLE IF NOT EXISTS copy_state (key TEXT PRIMARY KEY, value TEXT)')
  const version = await readState(db, 'version')
  if (version !== null && version !== COPY_VERSION) throw new CopyOutOfDateError()
  if (version === null) await writeState(db, 'version', COPY_VERSION)
  await db.execute(
    `INSERT INTO users (id, email, base_currency, created_at, updated_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(id) DO NOTHING`,
    [person.id, person.email, person.base_currency, person.created_at, person.created_at],
  )

  const { entries, cursor } = await readNewEntries(readPage, await readState(db, 'cursor'))
  if (cursor === null || entries.length === 0) return

  // Applied together, like a device's first sign-in, because an expense can be logged
  // pages before the category it needs.
  await db.transaction(async (tx) => {
    await applyEntries(tx, entries, new Set())
    await removeChargesOfStoppedSeries(tx)
    await writeState(tx, 'cursor', cursor)
  })
}
