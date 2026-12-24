import type { Database } from '@pancakemaker/ledger/interface'
import type { UserRow, CategoryRow, PanelRow, RouteRow } from '@pancakemaker/ledger/queries'
import { logSyncEntry } from '@pancakemaker/ledger/queries'
import { LOCAL_USER_EMAIL, seedDefaultData } from '@pancakemaker/ledger/seed'
import { moveYearNotes } from '../lib/year-notes.js'
import {
  clearSyncCursor,
  markHistorySynced,
  pullAllEntries,
  RECOVERED_TABLES,
} from './api-client.js'
import { mergeIntoAccount, type ServerUser } from './merge.js'
import { waitingReceipts } from './waiting-receipts.js'

const RESET_TABLES = [
  'expense_tags',
  'expense_reviews',
  'receipts',
  'expenses',
  'recurring_templates',
  'deleted_groups',
  'categories',
  'panels',
  'tags',
  'routes',
  'sync_log',
  'users',
]

export class AccountSwitchBlockedError extends Error {
  constructor() {
    super(
      'This device has changes or receipts from another account that have not synced yet. Sign in to that account first so they sync, then switch accounts.',
    )
    this.name = 'AccountSwitchBlockedError'
  }
}

export async function reconcileAfterAuth(db: Database, serverUser: ServerUser): Promise<void> {
  const users = await db.query<UserRow>('SELECT * FROM users LIMIT 1')
  let localUser = users[0]
  if (!localUser) return
  if (localUser.id === serverUser.id) return

  const belongsToAnotherAccount = localUser.email !== LOCAL_USER_EMAIL
  const hasUnsentWork =
    belongsToAnotherAccount &&
    ((await hasPendingChanges(db)) || (await waitingReceipts.list(localUser.id)).length > 0)
  if (hasUnsentWork) throw new AccountSwitchBlockedError()

  const history = await pullAllEntries()
  if (!history.success) {
    throw new Error(`Could not download account history: ${history.error}`)
  }

  if (belongsToAnotherAccount) {
    console.log('[reconcile] device belonged to another account, resetting it')
    localUser = await resetToFreshDevice(db, localUser.base_currency)
  }

  if (history.data.length === 0) {
    console.log('[reconcile] account is empty, adopting this device')
    await reconcileFirstDevice(db, localUser, serverUser)
  } else {
    console.log('[reconcile] account has %d entries, merging this device', history.data.length)
    await mergeIntoAccount(db, localUser, serverUser, history.data)
  }
  moveYearNotes(localUser.id, serverUser.id)
  for (const table of RECOVERED_TABLES) markHistorySynced(table, serverUser.id)
}

async function hasPendingChanges(db: Database): Promise<boolean> {
  const rows = await db.query<{ count: number }>(
    `SELECT COUNT(*) as count FROM sync_log
     WHERE synced_at IS NULL AND json_extract(payload, '$.generated') IS NULL`,
  )
  return rows[0].count > 0
}

async function resetToFreshDevice(db: Database, baseCurrency: string): Promise<UserRow> {
  await db.transaction(async (db) => {
    for (const table of RESET_TABLES) {
      await db.execute(`DELETE FROM ${table}`)
    }
    await seedDefaultData(db, LOCAL_USER_EMAIL, baseCurrency)
  })
  clearSyncCursor()
  const users = await db.query<UserRow>('SELECT * FROM users LIMIT 1')
  return users[0]
}

async function reconcileFirstDevice(
  db: Database,
  localUser: UserRow,
  serverUser: ServerUser,
): Promise<void> {
  await db.execute('PRAGMA foreign_keys=OFF')
  try {
    await db.execute('UPDATE users SET id = ?, email = ? WHERE id = ?', [
      serverUser.id,
      serverUser.email,
      localUser.id,
    ])
    await db.execute('UPDATE routes SET user_id = ? WHERE user_id = ?', [
      serverUser.id,
      localUser.id,
    ])
    await db.execute('UPDATE tags SET user_id = ? WHERE user_id = ?', [serverUser.id, localUser.id])
    await db.execute('UPDATE sync_log SET user_id = ? WHERE user_id = ?', [
      serverUser.id,
      localUser.id,
    ])
  } finally {
    await db.execute('PRAGMA foreign_keys=ON')
  }

  await clarifyOldPanelDeletes(db)
  await logSeedData(db, serverUser.id)
}

// Older versions logged a deleted panel the same way whether its expenses were moved or
// deleted. This device still knows: an expense last logged in that panel is gone only if
// it was deleted with it.
async function clarifyOldPanelDeletes(db: Database): Promise<void> {
  const deletes = await db.query<{ id: string; record_id: string; payload: string }>(
    `SELECT id, record_id, payload FROM sync_log
     WHERE table_name = 'panels' AND action = 'delete' AND synced_at IS NULL`,
  )
  const unclear = deletes
    .map((entry) => ({ ...entry, data: JSON.parse(entry.payload) as Record<string, unknown> }))
    .filter(({ data }) => data.reassignToPanelId === undefined)
  if (unclear.length === 0) return

  const existing = new Set(
    (await db.query<{ id: string }>('SELECT id FROM expenses')).map((expense) => expense.id),
  )
  const lastPanel = new Map<string, unknown>()
  for (const entry of await db.query<{ record_id: string; payload: string }>(
    "SELECT record_id, payload FROM sync_log WHERE table_name = 'expenses' ORDER BY id",
  )) {
    const { panel_id: panelId } = JSON.parse(entry.payload) as { panel_id?: unknown }
    if (panelId && !existing.has(entry.record_id)) lastPanel.set(entry.record_id, panelId)
  }
  const panelsOfGoneExpenses = new Set(lastPanel.values())
  for (const { id, record_id: panelId, data } of unclear) {
    if (!panelsOfGoneExpenses.has(panelId)) continue
    await db.execute('UPDATE sync_log SET payload = ? WHERE id = ?', [
      JSON.stringify({ ...data, expensesDeleted: true }),
      id,
    ])
  }
}

async function logSeedData(db: Database, userId: string): Promise<void> {
  const user = await db.query<UserRow>('SELECT * FROM users WHERE id = ?', [userId])
  if (user[0]) {
    const hasEntry = await hasCreateEntry(db, 'users', user[0].id)
    if (!hasEntry) {
      await logSyncEntry(db, userId, 'users', user[0].id, 'create', {
        id: user[0].id,
        email: user[0].email,
        base_currency: user[0].base_currency,
        created_at: user[0].created_at,
        updated_at: user[0].updated_at,
      })
    }
  }

  const routes = await db.query<RouteRow>('SELECT * FROM routes WHERE user_id = ?', [userId])
  for (const route of routes) {
    const hasEntry = await hasCreateEntry(db, 'routes', route.id)
    if (hasEntry) continue
    await logSyncEntry(db, userId, 'routes', route.id, 'create', {
      id: route.id,
      user_id: route.user_id,
      type: route.type,
      created_at: route.created_at,
      updated_at: route.updated_at,
    })
  }

  const categories = await db.query<CategoryRow>('SELECT * FROM categories')
  for (const cat of categories) {
    const hasEntry = await hasCreateEntry(db, 'categories', cat.id)
    if (hasEntry) continue
    await logSyncEntry(db, userId, 'categories', cat.id, 'create', {
      id: cat.id,
      route_id: cat.route_id,
      name: cat.name,
      color: cat.color,
      sort_order: cat.sort_order,
      created_at: cat.created_at,
      updated_at: cat.updated_at,
    })
  }

  const panels = await db.query<PanelRow>('SELECT * FROM panels')
  for (const panel of panels) {
    const hasEntry = await hasCreateEntry(db, 'panels', panel.id)
    if (hasEntry) continue
    await logSyncEntry(db, userId, 'panels', panel.id, 'create', {
      id: panel.id,
      route_id: panel.route_id,
      name: panel.name,
      currency: panel.currency,
      sort_order: panel.sort_order,
      recurrence_type: panel.recurrence_type,
      is_default: panel.is_default,
      is_archived: panel.is_archived,
      created_at: panel.created_at,
      updated_at: panel.updated_at,
    })
  }
}

async function hasCreateEntry(db: Database, tableName: string, recordId: string): Promise<boolean> {
  const rows = await db.query<{ count: number }>(
    "SELECT COUNT(*) as count FROM sync_log WHERE table_name = ? AND record_id = ? AND action = 'create'",
    [tableName, recordId],
  )
  return rows[0].count > 0
}
