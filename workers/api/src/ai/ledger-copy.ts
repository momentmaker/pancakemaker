import { applyEntries } from '@pancakemaker/ledger/apply-entries'
import type { Database } from '@pancakemaker/ledger/interface'
import { runMigrations } from '@pancakemaker/ledger/migrations'
import { removeChargesOfStoppedSeries } from '@pancakemaker/ledger/recurring-generator'
import type { SyncPullEntry } from '@pancakemaker/ledger/sync-entry'
import { readLog, type LogPage } from '../lib/sync-log.js'
import { HistoryTooLongError } from './errors.js'

// Raise this when a change to the shared rules would give an existing copy different rows. That
// also ends the AI connection for accounts whose whole log is over the limits below, because their
// copy can't be made again.
const COPY_VERSION = '1'

// Only here, because an AI can add thousands of tags at once and each is first looked up by name.
const TAG_NAME_INDEX = `CREATE INDEX IF NOT EXISTS idx_copy_tags_name
  ON tags(user_id, LOWER(name), created_at)`

// A refresh holds all new entries in memory, and a Durable Object has 128 MB. At both limits,
// with two bytes for each character, it was measured to use less than half of that.
export const MAX_NEW_ENTRIES = 30_000
export const MAX_NEW_CHARS = 12_000_000

export interface Person {
  id: string
  email: string
  base_currency: string
  created_at: string
}

export type ReadLogPage = (cursor: string | null) => Promise<LogPage>

// Thrown when the copy has to be emptied and refreshed again from the whole log.
export class CopyOutOfDateError extends Error {
  constructor(reason: string) {
    super(`This copy has to be rebuilt: ${reason}`)
    this.name = 'CopyOutOfDateError'
  }
}

export class WrongPersonError extends Error {
  constructor() {
    super('This copy belongs to another person')
    this.name = 'WrongPersonError'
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

/** How far the copy has read the log. */
export async function readCursor(db: Database): Promise<string> {
  return (await readState(db, 'cursor')) ?? ''
}

async function writeState(db: Database, key: string, value: string): Promise<void> {
  await db.execute('INSERT OR REPLACE INTO copy_state (key, value) VALUES (?, ?)', [key, value])
}

// Runs before the migrations, because a copy made by another version may not migrate.
async function claimCopy(db: Database, person: Person): Promise<void> {
  await db.execute('CREATE TABLE IF NOT EXISTS copy_state (key TEXT PRIMARY KEY, value TEXT)')
  const owner = await readState(db, 'person')
  if (owner !== null && owner !== person.id) throw new WrongPersonError()
  if (owner === null) await writeState(db, 'person', person.id)
  const version = await readState(db, 'version')
  if (version !== null && version !== COPY_VERSION) {
    throw new CopyOutOfDateError('it was made by another version of the shared rules')
  }
  if (version === null) await writeState(db, 'version', COPY_VERSION)
}

async function readNewEntries(
  readPage: ReadLogPage,
  start: string | null,
): Promise<{ entries: SyncPullEntry[]; cursor: string | null }> {
  let cursor = start
  let chars = 0
  const entries: SyncPullEntry[] = []
  for (;;) {
    const page = await readPage(cursor)
    entries.push(...page.entries)
    for (const { payload } of page.entries) chars += payload.length
    if (entries.length > MAX_NEW_ENTRIES || chars > MAX_NEW_CHARS) throw new HistoryTooLongError()
    const last = page.entries.at(-1)
    if (last) cursor = `${last.server_timestamp}|${last.id}`
    if (!page.hasMore) return { entries, cursor }
  }
}

// Read together, an expense that goes for good with its category or panel is gone before its
// tags are added. Those fail every time, and rebuilding the copy can't change that.
function mayApplyLater(failed: SyncPullEntry[], entries: SyncPullEntry[]): boolean {
  if (failed.some((entry) => entry.table_name !== 'expense_tags')) return true
  if (failed.length === 0) return false
  const positions = new Map(entries.map((entry, position) => [entry.id, position]))
  const goneAt = new Map<string, number>()
  for (const [position, entry] of entries.entries()) {
    if (entry.table_name !== 'expenses' || entry.action !== 'delete') continue
    const { deletedWith } = JSON.parse(entry.payload) as { deletedWith?: string }
    if (deletedWith) goneAt.set(entry.record_id, position)
  }
  return failed.some((entry) => {
    const [expenseId] = entry.record_id.split(':')
    return (goneAt.get(expenseId) ?? -1) < positions.get(entry.id)!
  })
}

export async function refreshCopy(
  db: Database,
  person: Person,
  readPage: ReadLogPage,
): Promise<void> {
  await claimCopy(db, person)
  await runMigrations(db)
  await db.execute(TAG_NAME_INDEX)
  await db.execute(
    `INSERT INTO users (id, email, base_currency, created_at, updated_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(id) DO NOTHING`,
    [person.id, person.email, person.base_currency, person.created_at, person.created_at],
  )

  const { entries, cursor } = await readNewEntries(readPage, await readState(db, 'cursor'))
  if (cursor === null || entries.length === 0) return
  // A failed entry may have needed one of the new ones, such as a category pushed after
  // its expenses.
  if (await readState(db, 'has_failed_entries')) {
    throw new CopyOutOfDateError('an entry failed to apply')
  }

  // Applied together, like a device's first sign-in, because an expense can be logged
  // pages before the category it needs.
  await db.transaction(async (tx) => {
    const failed: SyncPullEntry[] = []
    await applyEntries(tx, entries, new Set(), failed)
    if (mayApplyLater(failed, entries)) await writeState(tx, 'has_failed_entries', 'yes')
    await removeChargesOfStoppedSeries(tx)
    await writeState(tx, 'cursor', cursor)
  })
}
