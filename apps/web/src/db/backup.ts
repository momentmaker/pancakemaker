import type { Database } from '@pancakemaker/ledger/interface'
import { logTagLink } from '@pancakemaker/ledger/lenses'
import { logSyncEntry, type ExpenseRow } from '@pancakemaker/ledger/queries'
import {
  applyExpenseReview,
  logExpenseReview,
  type ExpenseReviewRecord,
} from '@pancakemaker/ledger/expense-reviews'
import { expenseOccurrenceKey, type ExpenseOccurrence } from '@pancakemaker/ledger/expense-key'
import type { ReceiptRow } from '@pancakemaker/ledger/receipts'
import { OUT_OF_SERIES } from '@pancakemaker/ledger/series-rules'

export const BACKUP_FORMAT = 'pancakemaker-backup'
export const BACKUP_VERSION = 1

type Row = Record<string, unknown>

export interface PancakeBackup {
  format: typeof BACKUP_FORMAT
  version: number
  exportedAt: string
  routes: Row[]
  categories: Row[]
  panels: Row[]
  expenses: Row[]
  tags: Row[]
  expenseTags: Row[]
  expenseReviews?: ExpenseReviewRecord[]
  receipts?: ReceiptRow[]
}

export interface RestoreSummary {
  added: number
  updated: number
  unchanged: number
  reviewsRestored?: number
  receiptsRestored?: number
  tagsRestored?: number
}

export class InvalidBackupError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'InvalidBackupError'
  }
}

export async function createBackup(db: Database): Promise<PancakeBackup> {
  return {
    format: BACKUP_FORMAT,
    version: BACKUP_VERSION,
    exportedAt: new Date().toISOString(),
    routes: await db.query<Row>('SELECT id, type FROM routes'),
    categories: await db.query<Row>('SELECT * FROM categories'),
    panels: await db.query<Row>('SELECT * FROM panels'),
    // Deleted rows are kept so a restored recurring series does not regrow
    // months the user removed.
    expenses: await db.query<Row>('SELECT * FROM expenses'),
    tags: await db.query<Row>('SELECT * FROM tags'),
    expenseTags: await db.query<Row>('SELECT * FROM expense_tags'),
    expenseReviews: await db.query<ExpenseReviewRecord>('SELECT * FROM expense_reviews'),
    receipts: await db.query<ReceiptRow>('SELECT * FROM receipts'),
  }
}

export function parseBackup(text: string): PancakeBackup {
  let data: unknown
  try {
    data = JSON.parse(text)
  } catch {
    throw new InvalidBackupError('This file is not a pancakemaker backup.')
  }
  const backup = data as Partial<PancakeBackup> | null
  if (!backup || backup.format !== BACKUP_FORMAT) {
    throw new InvalidBackupError('This file is not a pancakemaker backup.')
  }
  if (typeof backup.version !== 'number' || backup.version > BACKUP_VERSION) {
    throw new InvalidBackupError(
      'This backup was made by a newer version of pancakemaker. Update the app and try again.',
    )
  }
  for (const key of [
    'routes',
    'categories',
    'panels',
    'expenses',
    'tags',
    'expenseTags',
  ] as const) {
    if (!Array.isArray(backup[key])) {
      throw new InvalidBackupError(`This backup is incomplete: "${key}" is missing.`)
    }
  }
  if (backup.expenseReviews !== undefined && !Array.isArray(backup.expenseReviews)) {
    throw new InvalidBackupError('This backup contains invalid expense reviews.')
  }
  if (backup.receipts !== undefined && !Array.isArray(backup.receipts)) {
    throw new InvalidBackupError('This backup contains invalid receipts.')
  }
  return backup as PancakeBackup
}

function sameName(a: unknown, b: unknown): boolean {
  return String(a).trim().toLowerCase() === String(b).trim().toLowerCase()
}

async function columnsOf(db: Database, table: string): Promise<Set<string>> {
  const rows = await db.query<{ name: string }>(`PRAGMA table_info(${table})`)
  return new Set(rows.map((r) => r.name))
}

// Only columns this device's schema knows are written, so a backup from a
// newer app version still restores what it can.
async function insertRow(db: Database, table: string, row: Row, columns: Set<string>) {
  const cols = Object.keys(row).filter((c) => columns.has(c))
  await db.execute(
    `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`,
    cols.map((c) => row[c]),
  )
}

async function updateRow(db: Database, table: string, row: Row, columns: Set<string>) {
  const cols = Object.keys(row).filter((c) => columns.has(c) && c !== 'id')
  await db.execute(`UPDATE ${table} SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`, [
    ...cols.map((c) => row[c]),
    row.id,
  ])
}

async function idExists(db: Database, table: string, id: unknown): Promise<boolean> {
  const rows = await db.query<{ id: string }>(`SELECT id FROM ${table} WHERE id = ?`, [id])
  return rows.length > 0
}

// Deleting a category or panel keeps some of its recurring charges as deleted, in the place
// where their series continues, instead of removing them. Those that the series hides move there
// too, but weren't deleted.
async function wasDeletedWithGroup(
  db: Database,
  backedUp: Row,
  restored: Row,
  existing: ExpenseRow,
): Promise<boolean> {
  const isInPlace =
    existing.category_id === restored.category_id && existing.panel_id === restored.panel_id
  if (existing.deleted_at === null || existing.deleted_at === OUT_OF_SERIES) return false
  if (isInPlace) return false
  const deleted = await db.query('SELECT 1 FROM deleted_groups WHERE id IN (?, ?)', [
    backedUp.category_id,
    backedUp.panel_id,
  ])
  return deleted.length > 0
}

export async function restoreBackup(
  db: Database,
  userId: string,
  backup: PancakeBackup,
): Promise<RestoreSummary> {
  const summary: RestoreSummary = { added: 0, updated: 0, unchanged: 0 }
  const columns = {
    categories: await columnsOf(db, 'categories'),
    panels: await columnsOf(db, 'panels'),
    expenses: await columnsOf(db, 'expenses'),
    tags: await columnsOf(db, 'tags'),
    receipts: await columnsOf(db, 'receipts'),
  }

  await db.transaction(async (db) => {
    const localRoutes = await db.query<{ id: string; type: string }>(
      'SELECT id, type FROM routes WHERE user_id = ?',
      [userId],
    )
    const routeMap = new Map<unknown, string>()
    for (const route of backup.routes) {
      const local = localRoutes.find((r) => r.type === route.type)
      if (!local) throw new InvalidBackupError(`This device has no ${String(route.type)} route.`)
      routeMap.set(route.id, local.id)
    }

    const categoryMap = new Map<unknown, unknown>()
    const localCategories = await db.query<Row>('SELECT * FROM categories')
    for (const cat of backup.categories) {
      const routeId = routeMap.get(cat.route_id)
      const match = localCategories.find(
        (c) => c.route_id === routeId && sameName(c.name, cat.name),
      )
      if (match) {
        categoryMap.set(cat.id, match.id)
        continue
      }
      const row: Row = { ...cat, route_id: routeId }
      if (await idExists(db, 'categories', cat.id)) row.id = crypto.randomUUID()
      await insertRow(db, 'categories', row, columns.categories)
      await logSyncEntry(db, userId, 'categories', String(row.id), 'create', row)
      categoryMap.set(cat.id, row.id)
    }

    const panelMap = new Map<unknown, unknown>()
    const localPanels = await db.query<Row>('SELECT * FROM panels')
    for (const panel of backup.panels) {
      const routeId = routeMap.get(panel.route_id)
      const match = localPanels.find(
        (p) =>
          p.route_id === routeId &&
          sameName(p.name, panel.name) &&
          (p.recurrence_type ?? null) === (panel.recurrence_type ?? null),
      )
      if (match) {
        panelMap.set(panel.id, match.id)
        continue
      }
      const row: Row = { ...panel, route_id: routeId, is_default: 0 }
      if (await idExists(db, 'panels', panel.id)) row.id = crypto.randomUUID()
      await insertRow(db, 'panels', row, columns.panels)
      await logSyncEntry(db, userId, 'panels', String(row.id), 'create', row)
      panelMap.set(panel.id, row.id)
    }

    // Originals before their recurring copies, which reference them.
    const expenses = [...backup.expenses].sort(
      (a, b) => Number(a.source_expense_id != null) - Number(b.source_expense_id != null),
    )
    const insertedKeys = new Set<string>()
    for (const expense of expenses) {
      const row: Row = {
        ...expense,
        panel_id: panelMap.get(expense.panel_id),
        category_id: categoryMap.get(expense.category_id),
        template_id: null,
      }
      const existing = await db.query<ExpenseRow>('SELECT * FROM expenses WHERE id = ?', [
        expense.id,
      ])
      if (existing.length === 0) {
        await insertRow(db, 'expenses', row, columns.expenses)
        await logSyncEntry(db, userId, 'expenses', String(row.id), 'create', row)
        summary.added++
        if (row.deleted_at == null) {
          insertedKeys.add(expenseOccurrenceKey(row as unknown as ExpenseOccurrence))
        }
      } else if (
        row.deleted_at == null &&
        (await wasDeletedWithGroup(db, expense, row, existing[0]))
      ) {
        row.updated_at = new Date().toISOString()
        await updateRow(db, 'expenses', row, columns.expenses)
        await logSyncEntry(db, userId, 'expenses', String(row.id), 'create', row)
        summary.added++
        insertedKeys.add(expenseOccurrenceKey(row as unknown as ExpenseOccurrence))
      } else if (String(expense.updated_at) > existing[0].updated_at) {
        await updateRow(db, 'expenses', row, columns.expenses)
        await logSyncEntry(db, userId, 'expenses', String(row.id), 'update', row)
        summary.updated++
      } else {
        summary.unchanged++
      }
    }

    for (const review of backup.expenseReviews ?? []) {
      const [existing] = await db.query<ExpenseReviewRecord>(
        'SELECT * FROM expense_reviews WHERE id = ?',
        [review.id],
      )
      if (existing && existing.updated_at >= review.updated_at) continue
      await applyExpenseReview(db, review)
      await logExpenseReview(db, userId, review)
      summary.reviewsRestored = (summary.reviewsRestored ?? 0) + 1
    }

    for (const receipt of backup.receipts ?? []) {
      const row: Row = { ...receipt }
      const [existing] = await db.query<{ updated_at: string; deleted_at: string | null }>(
        'SELECT updated_at, deleted_at FROM receipts WHERE id = ?',
        [receipt.id],
      )
      // Deleting a category or panel marks receipts removed after the backup was made,
      // so they come back with their expense even though the local copy is newer.
      const returnsWithExpense =
        Boolean(existing?.deleted_at) &&
        !receipt.deleted_at &&
        receipt.expense_key !== null &&
        insertedKeys.has(receipt.expense_key)
      if (returnsWithExpense) row.updated_at = new Date().toISOString()
      else if (existing && existing.updated_at >= receipt.updated_at) continue
      if (existing) await updateRow(db, 'receipts', row, columns.receipts)
      else await insertRow(db, 'receipts', row, columns.receipts)
      await logSyncEntry(db, userId, 'receipts', receipt.id, existing ? 'update' : 'create', row)
      summary.receiptsRestored = (summary.receiptsRestored ?? 0) + 1
    }

    const tagMap = new Map<unknown, unknown>()
    const localTags = await db.query<Row>('SELECT * FROM tags WHERE user_id = ?', [userId])
    for (const tag of backup.tags) {
      const match = localTags.find((t) => sameName(t.name, tag.name))
      if (match) {
        tagMap.set(tag.id, match.id)
        continue
      }
      const row: Row = { ...tag, user_id: userId }
      if (await idExists(db, 'tags', tag.id)) row.id = crypto.randomUUID()
      await insertRow(db, 'tags', row, columns.tags)
      await logSyncEntry(db, userId, 'tags', String(row.id), 'create', row)
      tagMap.set(tag.id, row.id)
    }
    for (const link of backup.expenseTags) {
      const tagId = String(tagMap.get(link.tag_id))
      const existing = await db.query(
        'SELECT 1 FROM expense_tags WHERE expense_id = ? AND tag_id = ?',
        [link.expense_id, tagId],
      )
      if (existing.length > 0) continue
      await db.execute('INSERT INTO expense_tags (expense_id, tag_id) VALUES (?, ?)', [
        link.expense_id,
        tagId,
      ])
      await logTagLink(db, userId, String(link.expense_id), tagId)
      summary.tagsRestored = (summary.tagsRestored ?? 0) + 1
    }
  })

  return summary
}
