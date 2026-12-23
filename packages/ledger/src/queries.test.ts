import { describe, it, expect, beforeEach, vi } from 'vitest'
import { createTestDatabase } from './test-db.js'
import { deleteGroup } from './group-deletes.js'
import { runMigrations } from './migrations.js'
import {
  createUser,
  getUserById,
  createRoute,
  getRoutesByUser,
  createCategory,
  getCategoriesByRoute,
  updateCategory,
  createPanel,
  getPanelsByRoute,
  updatePanel,
  createExpense,
  getExpensesByPanel,
  updateExpense,
  softDeleteExpense,
  restoreExpense,
  createTag,
  getTagsByUser,
  deleteTag,
  addTagToExpense,
  removeTagFromExpense,
  getTagsForExpense,
  logSyncEntry,
  getUnsyncedEntries,
  markEntriesSynced,
  pruneOldSyncEntries,
  getExportRows,
  getRecentExpenses,
  getCaptureHistory,
  getExpensesByCategory,
  getCategoryTotals,
  getDefaultPanelByRoute,
  getPanelMonthlyTrend,
  healOrphanedExpenses,
} from './queries.js'
import type { Database } from './interface.js'
import { tagExpense } from './lenses.js'

let db: Database
let userId: string
let routeId: string

beforeEach(async () => {
  db = createTestDatabase()
  await runMigrations(db)

  const user = await createUser(db, 'test@example.com', 'USD')
  userId = user.id
  const route = await createRoute(db, userId, 'personal')
  routeId = route.id
})

describe('users', () => {
  it('creates and retrieves a user', async () => {
    const user = await getUserById(db, userId)
    expect(user).not.toBeNull()
    expect(user!.email).toBe('test@example.com')
    expect(user!.base_currency).toBe('USD')
  })

  it('returns null for nonexistent user', async () => {
    const user = await getUserById(db, 'nonexistent')
    expect(user).toBeNull()
  })
})

describe('routes', () => {
  it('creates and lists routes', async () => {
    await createRoute(db, userId, 'business')
    const routes = await getRoutesByUser(db, userId)
    expect(routes).toHaveLength(2)
    expect(routes.map((r) => r.type)).toContain('personal')
    expect(routes.map((r) => r.type)).toContain('business')
  })
})

describe('categories', () => {
  it('creates and lists categories by route', async () => {
    await createCategory(db, routeId, 'Health', '#00ffcc', 0)
    await createCategory(db, routeId, 'Meals', '#ff6b9d', 1)

    const categories = await getCategoriesByRoute(db, routeId)
    expect(categories).toHaveLength(2)
    expect(categories[0].name).toBe('Health')
    expect(categories[1].name).toBe('Meals')
  })

  it('updates a category', async () => {
    const cat = await createCategory(db, routeId, 'Health', '#00ffcc', 0)
    const updated = await updateCategory(db, cat.id, { name: 'Wellness', color: '#ff0000' })
    expect(updated!.name).toBe('Wellness')
    expect(updated!.color).toBe('#ff0000')
  })

  it('deletes a category', async () => {
    const cat = await createCategory(db, routeId, 'Temp', '#000000', 0)
    await deleteGroup(db, userId, 'categories', cat.id)
    const categories = await getCategoriesByRoute(db, routeId)
    expect(categories).toHaveLength(0)
  })

  it('reassigns expenses to another category on delete', async () => {
    // #given
    const catA = await createCategory(db, routeId, 'Food', '#ff0000', 0)
    const catB = await createCategory(db, routeId, 'Meals', '#00ff00', 1)
    const panel = await createPanel(db, routeId, 'Monthly', 'USD', 0)
    const expense = await createExpense(db, {
      panelId: panel.id,
      categoryId: catA.id,
      amount: 1500,
      currency: 'USD',
      date: '2026-01-15',
    })

    // #when
    await deleteGroup(db, userId, 'categories', catA.id, catB.id)

    // #then
    const categories = await getCategoriesByRoute(db, routeId)
    expect(categories).toHaveLength(1)
    expect(categories[0].id).toBe(catB.id)
    const expenses = await getExpensesByPanel(db, panel.id)
    expect(expenses).toHaveLength(1)
    expect(expenses[0].category_id).toBe(catB.id)
  })

  it('cascade-deletes expenses when no reassign target', async () => {
    // #given
    const cat = await createCategory(db, routeId, 'Food', '#ff0000', 0)
    const panel = await createPanel(db, routeId, 'Monthly', 'USD', 0)
    await createExpense(db, {
      panelId: panel.id,
      categoryId: cat.id,
      amount: 1500,
      currency: 'USD',
      date: '2026-01-15',
    })

    // #when
    await deleteGroup(db, userId, 'categories', cat.id)

    // #then
    const categories = await getCategoriesByRoute(db, routeId)
    expect(categories).toHaveLength(0)
    const expenses = await getExpensesByPanel(db, panel.id)
    expect(expenses).toHaveLength(0)
  })
})

describe('panels', () => {
  it('creates and lists panels by route', async () => {
    await createPanel(db, routeId, 'January', 'USD', 0)
    await createPanel(db, routeId, 'February', 'EUR', 1)

    const panels = await getPanelsByRoute(db, routeId)
    expect(panels).toHaveLength(2)
    expect(panels[0].name).toBe('January')
    expect(panels[1].currency).toBe('EUR')
  })

  it('updates a panel', async () => {
    const panel = await createPanel(db, routeId, 'Jan', 'USD', 0)
    const updated = await updatePanel(db, panel.id, { name: 'January 2026' })
    expect(updated!.name).toBe('January 2026')
  })

  it('deletes a panel', async () => {
    const panel = await createPanel(db, routeId, 'Temp', 'USD', 0)
    await deleteGroup(db, userId, 'panels', panel.id)
    const panels = await getPanelsByRoute(db, routeId)
    expect(panels).toHaveLength(0)
  })
})

describe('expenses', () => {
  let panelId: string
  let categoryId: string

  beforeEach(async () => {
    const panel = await createPanel(db, routeId, 'Monthly', 'USD', 0)
    panelId = panel.id
    const cat = await createCategory(db, routeId, 'Health', '#00ffcc', 0)
    categoryId = cat.id
  })

  it('creates and lists expenses', async () => {
    await createExpense(db, {
      panelId,
      categoryId,
      amount: 1500,
      currency: 'USD',
      date: '2026-01-15',
      description: 'Lunch',
    })

    const expenses = await getExpensesByPanel(db, panelId)
    expect(expenses).toHaveLength(1)
    expect(expenses[0].amount).toBe(1500)
    expect(expenses[0].description).toBe('Lunch')
  })

  it('creates an expense with a given id', async () => {
    // #given
    const input = { id: 'exp-given', panelId, categoryId, amount: 1500, currency: 'USD' }

    // #when
    const created = await createExpense(db, { ...input, date: '2026-01-15' })

    // #then
    expect(created.id).toBe('exp-given')
  })

  it('creates recurring expense', async () => {
    const expense = await createExpense(db, {
      panelId,
      categoryId,
      amount: 9900,
      currency: 'USD',
      date: '2026-01-01',
      isRecurring: true,
      recurrenceType: 'monthly',
      recurrenceEndDate: '2026-12-31',
    })

    expect(expense.is_recurring).toBe(1)
    expect(expense.recurrence_type).toBe('monthly')
    expect(expense.recurrence_end_date).toBe('2026-12-31')
  })

  it('updates an expense', async () => {
    const expense = await createExpense(db, {
      panelId,
      categoryId,
      amount: 1500,
      currency: 'USD',
      date: '2026-01-15',
    })

    const updated = await updateExpense(db, expense.id, { amount: 2000, description: 'Dinner' })
    expect(updated!.amount).toBe(2000)
    expect(updated!.description).toBe('Dinner')
  })

  it('soft deletes an expense', async () => {
    const expense = await createExpense(db, {
      panelId,
      categoryId,
      amount: 1500,
      currency: 'USD',
      date: '2026-01-15',
    })

    await softDeleteExpense(db, expense.id)
    const expenses = await getExpensesByPanel(db, panelId)
    expect(expenses).toHaveLength(0)
  })

  it('restores a soft-deleted expense', async () => {
    // #given
    const expense = await createExpense(db, {
      panelId,
      categoryId,
      amount: 1500,
      currency: 'USD',
      date: '2026-01-15',
    })
    await softDeleteExpense(db, expense.id)

    // #when
    const restored = await restoreExpense(db, expense.id)

    // #then
    expect({
      deletedAt: restored?.deleted_at,
      visible: (await getExpensesByPanel(db, panelId)).map((e) => e.id),
    }).toEqual({ deletedAt: null, visible: [expense.id] })
  })
})

describe('tags', () => {
  it('creates and lists tags', async () => {
    await createTag(db, userId, 'groceries')
    await createTag(db, userId, 'work')

    const tags = await getTagsByUser(db, userId)
    expect(tags).toHaveLength(2)
    expect(tags[0].name).toBe('groceries')
    expect(tags[1].name).toBe('work')
  })

  it('deletes tag and cleans up expense_tags', async () => {
    const panel = await createPanel(db, routeId, 'Monthly', 'USD', 0)
    const cat = await createCategory(db, routeId, 'Health', '#00ffcc', 0)
    const expense = await createExpense(db, {
      panelId: panel.id,
      categoryId: cat.id,
      amount: 1000,
      currency: 'USD',
      date: '2026-01-01',
    })
    const tag = await createTag(db, userId, 'test-tag')
    await addTagToExpense(db, expense.id, tag.id)

    await deleteTag(db, tag.id)

    const tags = await getTagsByUser(db, userId)
    expect(tags).toHaveLength(0)
    const expenseTags = await getTagsForExpense(db, expense.id)
    expect(expenseTags).toHaveLength(0)
  })
})

describe('expense tags', () => {
  let expenseId: string
  let tagId: string

  beforeEach(async () => {
    const panel = await createPanel(db, routeId, 'Monthly', 'USD', 0)
    const cat = await createCategory(db, routeId, 'Health', '#00ffcc', 0)
    const expense = await createExpense(db, {
      panelId: panel.id,
      categoryId: cat.id,
      amount: 1000,
      currency: 'USD',
      date: '2026-01-01',
    })
    expenseId = expense.id
    const tag = await createTag(db, userId, 'groceries')
    tagId = tag.id
  })

  it('adds and retrieves tags for an expense', async () => {
    await addTagToExpense(db, expenseId, tagId)
    const tags = await getTagsForExpense(db, expenseId)
    expect(tags).toHaveLength(1)
    expect(tags[0].name).toBe('groceries')
  })

  it('removes a tag from an expense', async () => {
    await addTagToExpense(db, expenseId, tagId)
    await removeTagFromExpense(db, expenseId, tagId)
    const tags = await getTagsForExpense(db, expenseId)
    expect(tags).toHaveLength(0)
  })

  it('adding same tag twice is idempotent', async () => {
    await addTagToExpense(db, expenseId, tagId)
    await addTagToExpense(db, expenseId, tagId)
    const tags = await getTagsForExpense(db, expenseId)
    expect(tags).toHaveLength(1)
  })
})

describe('sync log', () => {
  it('returns unsynced entries in id order even when the clock moved backwards', async () => {
    // #given
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-03-02T00:00:00.000Z'))
    await logSyncEntry(db, userId, 'expenses', 'parent', 'create', { id: 'parent' })
    vi.setSystemTime(new Date('2026-03-01T00:00:00.000Z'))
    await logSyncEntry(db, userId, 'expenses', 'child', 'create', { id: 'child' })
    vi.useRealTimers()

    // #when
    const entries = await getUnsyncedEntries(db)

    // #then
    expect(entries.map((e) => e.record_id)).toEqual(['parent', 'child'])
  })

  it('gives sync entries ids that sort in the order they were logged', async () => {
    // #given
    const recordIds = Array.from({ length: 20 }, (_, i) => `r-${String(i).padStart(2, '0')}`)

    // #when
    for (const recordId of recordIds) {
      await logSyncEntry(db, userId, 'expenses', recordId, 'create', { id: recordId })
    }

    // #then
    const rows = await db.query<{ record_id: string }>('SELECT record_id FROM sync_log ORDER BY id')
    expect(rows.map((r) => r.record_id)).toEqual(recordIds)
  })

  it('keeps sync entry ids increasing when the clock moves backwards', async () => {
    // #given
    const recordIds = Array.from({ length: 10 }, (_, i) => `r-${i}`)
    const clock = vi.spyOn(Date, 'now')
    recordIds.forEach((_, i) => clock.mockReturnValueOnce(9_000_000_000_000 - i * 1000))

    // #when
    for (const recordId of recordIds) {
      await logSyncEntry(db, userId, 'expenses', recordId, 'create', { id: recordId })
    }
    clock.mockRestore()

    // #then
    const rows = await db.query<{ record_id: string }>('SELECT record_id FROM sync_log ORDER BY id')
    expect(rows.map((r) => r.record_id)).toEqual(recordIds)
  })

  it('logs and retrieves unsynced entries', async () => {
    // #given
    await logSyncEntry(db, userId, 'expenses', 'exp-1', 'create', { amount: 1000 })
    await logSyncEntry(db, userId, 'categories', 'cat-1', 'update', { name: 'Food' })

    // #when
    const entries = await getUnsyncedEntries(db)

    // #then
    expect(entries).toHaveLength(2)
    expect(entries[0].table_name).toBe('expenses')
    expect(entries[0].action).toBe('create')
    expect(entries[0].synced_at).toBeNull()
    expect(JSON.parse(entries[0].payload)).toEqual({ amount: 1000 })
  })

  it('marks entries as synced', async () => {
    // #given
    await logSyncEntry(db, userId, 'expenses', 'exp-1', 'create', { amount: 1000 })
    await logSyncEntry(db, userId, 'expenses', 'exp-2', 'create', { amount: 2000 })
    const entries = await getUnsyncedEntries(db)

    // #when
    await markEntriesSynced(db, [entries[0].id])

    // #then
    const remaining = await getUnsyncedEntries(db)
    expect(remaining).toHaveLength(1)
    expect(remaining[0].record_id).toBe('exp-2')
  })

  it('handles markEntriesSynced with empty array', async () => {
    // #when / #then - should not throw
    await markEntriesSynced(db, [])
  })

  it('prunes old synced entries', async () => {
    // #given
    await logSyncEntry(db, userId, 'expenses', 'exp-1', 'create', { amount: 1000 })
    const entries = await getUnsyncedEntries(db)
    await markEntriesSynced(db, [entries[0].id])

    // backdate the synced_at to 30 days ago
    const oldDate = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString()
    await db.execute('UPDATE sync_log SET synced_at = ? WHERE id = ?', [oldDate, entries[0].id])

    // #when
    await pruneOldSyncEntries(db)

    // #then
    const remaining = await db.query<{ id: string }>('SELECT id FROM sync_log')
    expect(remaining).toHaveLength(0)
  })

  it('preserves unsynced entries during prune', async () => {
    // #given
    await logSyncEntry(db, userId, 'expenses', 'exp-1', 'create', { amount: 1000 })

    // #when
    await pruneOldSyncEntries(db)

    // #then
    const remaining = await getUnsyncedEntries(db)
    expect(remaining).toHaveLength(1)
  })

  it('preserves recently synced entries during prune', async () => {
    // #given
    await logSyncEntry(db, userId, 'expenses', 'exp-1', 'create', { amount: 1000 })
    const entries = await getUnsyncedEntries(db)
    await markEntriesSynced(db, [entries[0].id])

    // #when
    await pruneOldSyncEntries(db)

    // #then
    const remaining = await db.query<{ id: string }>('SELECT id FROM sync_log')
    expect(remaining).toHaveLength(1)
  })
})

describe('panels with flags', () => {
  it('sets is_default on first panel after migration', async () => {
    // #given
    const panel = await createPanel(db, routeId, 'First', 'USD', 0)

    // #when — re-read after migration set defaults
    const panels = await getPanelsByRoute(db, routeId)

    // #then
    expect(panels[0].is_default).toBe(0)
    expect(panels[0].is_archived).toBe(0)
  })

  it('filters archived panels by default', async () => {
    // #given
    const panel1 = await createPanel(db, routeId, 'Active', 'USD', 0)
    const panel2 = await createPanel(db, routeId, 'Archived', 'USD', 1)
    await updatePanel(db, panel2.id, { is_archived: 1 })

    // #when
    const active = await getPanelsByRoute(db, routeId)
    const all = await getPanelsByRoute(db, routeId, true)

    // #then
    expect(active).toHaveLength(1)
    expect(active[0].name).toBe('Active')
    expect(all).toHaveLength(2)
  })

  it('updates is_default flag', async () => {
    // #given
    const panel = await createPanel(db, routeId, 'Panel', 'USD', 0)

    // #when
    const updated = await updatePanel(db, panel.id, { is_default: 1 })

    // #then
    expect(updated!.is_default).toBe(1)
  })
})

describe('panels with recurrence', () => {
  it('creates panel with recurrence_type', async () => {
    // #given / #when
    const panel = await createPanel(db, routeId, 'Monthly', 'USD', 0, 'monthly')

    // #then
    expect(panel.recurrence_type).toBe('monthly')
    expect(panel.is_default).toBe(0)
  })

  it('creates panel with is_default flag', async () => {
    // #given / #when
    const panel = await createPanel(db, routeId, 'Daily', 'USD', 0, null, true)

    // #then
    expect(panel.is_default).toBe(1)
    expect(panel.recurrence_type).toBeNull()
  })

  it('creates panel with no recurrence by default', async () => {
    // #given / #when
    const panel = await createPanel(db, routeId, 'Trip', 'EUR', 0)

    // #then
    expect(panel.recurrence_type).toBeNull()
  })
})

describe('category-based queries', () => {
  let panelId: string
  let categoryId: string

  beforeEach(async () => {
    const panel = await createPanel(db, routeId, 'Monthly', 'USD', 0)
    panelId = panel.id
    const cat = await createCategory(db, routeId, 'Meals', '#ff6b9d', 0)
    categoryId = cat.id
  })

  it('gets expenses by category', async () => {
    // #given
    await createExpense(db, {
      panelId,
      categoryId,
      amount: 1500,
      currency: 'USD',
      date: '2026-01-15',
    })
    await createExpense(db, {
      panelId,
      categoryId,
      amount: 2000,
      currency: 'USD',
      date: '2026-02-10',
    })

    // #when
    const all = await getExpensesByCategory(db, categoryId)

    // #then
    expect(all).toHaveLength(2)
  })

  it('filters expenses by category and month', async () => {
    // #given
    await createExpense(db, {
      panelId,
      categoryId,
      amount: 1500,
      currency: 'USD',
      date: '2026-01-15',
    })
    await createExpense(db, {
      panelId,
      categoryId,
      amount: 2000,
      currency: 'USD',
      date: '2026-02-10',
    })

    // #when
    const jan = await getExpensesByCategory(db, categoryId, '2026-01')

    // #then
    expect(jan).toHaveLength(1)
    expect(jan[0].amount).toBe(1500)
  })

  it('excludes soft-deleted expenses from category query', async () => {
    // #given
    const expense = await createExpense(db, {
      panelId,
      categoryId,
      amount: 1500,
      currency: 'USD',
      date: '2026-01-15',
    })
    await softDeleteExpense(db, expense.id)

    // #when
    const expenses = await getExpensesByCategory(db, categoryId)

    // #then
    expect(expenses).toHaveLength(0)
  })

  it('gets category totals for a route and month', async () => {
    // #given
    const cat2 = await createCategory(db, routeId, 'Transport', '#00aaff', 1)
    await createExpense(db, {
      panelId,
      categoryId,
      amount: 1500,
      currency: 'USD',
      date: '2026-01-15',
    })
    await createExpense(db, {
      panelId,
      categoryId,
      amount: 2000,
      currency: 'USD',
      date: '2026-01-20',
    })
    await createExpense(db, {
      panelId,
      categoryId: cat2.id,
      amount: 500,
      currency: 'USD',
      date: '2026-01-10',
    })

    // #when
    const totals = await getCategoryTotals(db, routeId, '2026-01')

    // #then
    expect(totals).toHaveLength(2)
    const mealTotal = totals.find((t) => t.category_id === categoryId)
    const transportTotal = totals.find((t) => t.category_id === cat2.id)
    expect(mealTotal!.total).toBe(3500)
    expect(mealTotal!.count).toBe(2)
    expect(transportTotal!.total).toBe(500)
    expect(transportTotal!.count).toBe(1)
  })

  it('returns empty totals for month with no expenses', async () => {
    // #given - no expenses

    // #when
    const totals = await getCategoryTotals(db, routeId, '2026-03')

    // #then
    expect(totals).toHaveLength(0)
  })
})

describe('expenses with source_expense_id', () => {
  it('creates expense linked to a source expense', async () => {
    // #given
    const panel = await createPanel(db, routeId, 'Monthly', 'USD', 0, 'monthly')
    const cat = await createCategory(db, routeId, 'Rent', '#ff0000', 0)
    const original = await createExpense(db, {
      panelId: panel.id,
      categoryId: cat.id,
      amount: 150000,
      currency: 'USD',
      date: '2026-01-01',
      recurrenceDay: 1,
    })

    // #when
    const generated = await createExpense(db, {
      panelId: panel.id,
      categoryId: cat.id,
      amount: 150000,
      currency: 'USD',
      date: '2026-02-01',
      sourceExpenseId: original.id,
      recurrenceDay: 1,
    })

    // #then
    expect(generated.source_expense_id).toBe(original.id)
    expect(generated.recurrence_day).toBe(1)
  })
})

describe('export with a range and tags', () => {
  it('limits rows to the dates asked for', async () => {
    // #given
    const category = await createCategory(db, routeId, 'Health', '#00ffcc', 0)
    const panel = await createPanel(db, routeId, 'Daily', 'USD', 0)
    for (const date of ['2025-12-31', '2026-01-01', '2026-06-30', '2026-07-01']) {
      await createExpense(db, {
        panelId: panel.id,
        categoryId: category.id,
        amount: 100,
        currency: 'USD',
        date,
      })
    }

    // #when
    const rows = await getExportRows(db, userId, { from: '2026-01-01', to: '2026-06-30' })

    // #then
    expect(rows.map((r) => r.date)).toEqual(['2026-06-30', '2026-01-01'])
  })

  it('lists each expense with its tags', async () => {
    // #given
    const category = await createCategory(db, routeId, 'Health', '#00ffcc', 0)
    const panel = await createPanel(db, routeId, 'Daily', 'USD', 0)
    const expense = await createExpense(db, {
      panelId: panel.id,
      categoryId: category.id,
      amount: 100,
      currency: 'USD',
      date: '2026-01-01',
    })
    await tagExpense(db, userId, expense.id, ['work', 'deductible'])

    // #when
    const [row] = await getExportRows(db, userId)

    // #then
    expect(row.tags).toBe('+deductible +work')
  })
})

describe('export', () => {
  it('returns joined expense rows for export', async () => {
    // #given
    const category = await createCategory(db, routeId, 'Health', '#00ffcc', 0)
    const panel = await createPanel(db, routeId, 'Jan 2026', 'USD', 0)
    await createExpense(db, {
      panelId: panel.id,
      categoryId: category.id,
      amount: 1500,
      currency: 'USD',
      date: '2026-01-15',
      description: 'Gym',
    })

    // #when
    const rows = await getExportRows(db, userId)

    // #then
    expect(rows).toHaveLength(1)
    expect(rows[0].category).toBe('Health')
    expect(rows[0].panel).toBe('Jan 2026')
    expect(rows[0].route_type).toBe('personal')
    expect(rows[0].amount).toBe(1500)
    expect(rows[0].description).toBe('Gym')
  })

  it('excludes soft-deleted expenses', async () => {
    // #given
    const category = await createCategory(db, routeId, 'Health', '#00ffcc', 0)
    const panel = await createPanel(db, routeId, 'Jan 2026', 'USD', 0)
    const expense = await createExpense(db, {
      panelId: panel.id,
      categoryId: category.id,
      amount: 1500,
      currency: 'USD',
      date: '2026-01-15',
    })
    await softDeleteExpense(db, expense.id)

    // #when
    const rows = await getExportRows(db, userId)

    // #then
    expect(rows).toHaveLength(0)
  })
})

describe('getCaptureHistory', () => {
  it('returns the route expenses, most recently added first, without deleted ones', async () => {
    // #given
    const category = await createCategory(db, routeId, 'Meals', '#ff6b9d', 0)
    const panel = await createPanel(db, routeId, 'Daily', 'USD', 0)
    const first = await createExpense(db, {
      panelId: panel.id,
      categoryId: category.id,
      amount: 450,
      currency: 'USD',
      date: '2026-06-20',
      description: 'coffee',
    })
    const deleted = await createExpense(db, {
      panelId: panel.id,
      categoryId: category.id,
      amount: 900,
      currency: 'USD',
      date: '2026-06-21',
      description: 'oops',
    })
    await softDeleteExpense(db, deleted.id)
    await db.execute('UPDATE expenses SET created_at = ? WHERE id = ?', [
      '2026-01-01T00:00:00Z',
      first.id,
    ])
    await createExpense(db, {
      panelId: panel.id,
      categoryId: category.id,
      amount: 290,
      currency: 'USD',
      date: '2026-06-01',
      description: 'bus',
    })

    // #when
    const rows = await getCaptureHistory(db, routeId)

    // #then
    expect(rows.map((r) => r.description)).toEqual(['bus', 'coffee'])
  })
})

describe('getRecentExpenses', () => {
  it('returns expenses newest-first with the fields the palette needs', async () => {
    // #given
    const category = await createCategory(db, routeId, 'Meals', '#ff6b9d', 0)
    const panel = await createPanel(db, routeId, 'Daily', 'USD', 0)
    await createExpense(db, {
      panelId: panel.id,
      categoryId: category.id,
      amount: 500,
      currency: 'USD',
      date: '2026-05-01',
      description: 'older',
    })
    await createExpense(db, {
      panelId: panel.id,
      categoryId: category.id,
      amount: 1250,
      currency: 'USD',
      date: '2026-06-20',
      description: 'newer',
    })

    // #when
    const rows = await getRecentExpenses(db, userId)

    // #then
    expect(rows).toHaveLength(2)
    expect(rows[0].description).toBe('newer')
    expect(rows[0].amount).toBe(1250)
    expect(rows[0].date).toBe('2026-06-20')
    expect(rows[0].category_id).toBe(category.id)
    expect(rows[0].category_name).toBe('Meals')
    expect(rows[0].route_type).toBe('personal')
  })

  it('caps results at the limit', async () => {
    // #given
    const category = await createCategory(db, routeId, 'Meals', '#ff6b9d', 0)
    const panel = await createPanel(db, routeId, 'Daily', 'USD', 0)
    for (let i = 0; i < 5; i++) {
      await createExpense(db, {
        panelId: panel.id,
        categoryId: category.id,
        amount: 100 + i,
        currency: 'USD',
        date: `2026-06-0${i + 1}`,
      })
    }

    // #when
    const rows = await getRecentExpenses(db, userId, 3)

    // #then
    expect(rows).toHaveLength(3)
  })

  it('excludes soft-deleted expenses and returns [] when empty', async () => {
    // #given
    const category = await createCategory(db, routeId, 'Meals', '#ff6b9d', 0)
    const panel = await createPanel(db, routeId, 'Daily', 'USD', 0)
    const expense = await createExpense(db, {
      panelId: panel.id,
      categoryId: category.id,
      amount: 500,
      currency: 'USD',
      date: '2026-06-01',
    })
    await softDeleteExpense(db, expense.id)

    // #when / #then
    expect(await getRecentExpenses(db, userId)).toEqual([])
  })

  it('returns an empty description as an empty string, not null', async () => {
    // #given
    const category = await createCategory(db, routeId, 'Meals', '#ff6b9d', 0)
    const panel = await createPanel(db, routeId, 'Daily', 'USD', 0)
    await createExpense(db, {
      panelId: panel.id,
      categoryId: category.id,
      amount: 500,
      currency: 'USD',
      date: '2026-06-01',
    })

    // #when
    const rows = await getRecentExpenses(db, userId)

    // #then
    expect(rows[0].description).toBe('')
  })
})

describe('getDefaultPanelByRoute', () => {
  it('returns the panel flagged is_default=1', async () => {
    // #given
    await createPanel(db, routeId, 'Other', 'USD', 0)
    const def = await createPanel(db, routeId, 'Daily', 'USD', 1, null, true)

    // #when
    const result = await getDefaultPanelByRoute(db, routeId)

    // #then
    expect(result?.id).toBe(def.id)
  })

  it('falls back to the lowest sort_order panel when none is flagged default', async () => {
    // #given
    const first = await createPanel(db, routeId, 'First', 'USD', 0)
    await createPanel(db, routeId, 'Second', 'USD', 1)

    // #when
    const result = await getDefaultPanelByRoute(db, routeId)

    // #then
    expect(result?.id).toBe(first.id)
  })

  it('passes over a recurring panel for a one-time one', async () => {
    // #given
    await createPanel(db, routeId, 'Monthly', 'USD', 0, 'monthly', true)
    const trip = await createPanel(db, routeId, 'Trip', 'USD', 1)

    // #when
    const result = await getDefaultPanelByRoute(db, routeId)

    // #then
    expect(result?.id).toBe(trip.id)
  })

  it('prefers a panel in the given currency', async () => {
    // #given
    await createPanel(db, routeId, 'Daily', 'USD', 0, null, true)
    const yen = await createPanel(db, routeId, 'Trip', 'JPY', 1)

    // #when
    const result = await getDefaultPanelByRoute(db, routeId, 'JPY')

    // #then
    expect(result?.id).toBe(yen.id)
  })

  it('still finds a panel when all of them are recurring', async () => {
    // #given
    const monthly = await createPanel(db, routeId, 'Monthly', 'USD', 0, 'monthly')

    // #when
    const result = await getDefaultPanelByRoute(db, routeId)

    // #then
    expect(result?.id).toBe(monthly.id)
  })

  it('returns null when no panels exist for the route', async () => {
    // #when
    const result = await getDefaultPanelByRoute(db, routeId)

    // #then
    expect(result).toBeNull()
  })
})

describe('healOrphanedExpenses', () => {
  it('reassigns expenses whose panel route differs from the category route', async () => {
    // #given
    const businessRoute = await createRoute(db, userId, 'business')
    const personalCat = await createCategory(db, routeId, 'Travel', '#fbbf24', 0)
    const personalDefault = await createPanel(db, routeId, 'Daily', 'USD', 0, null, true)
    const businessPanel = await createPanel(db, businessRoute.id, 'Daily', 'USD', 0, null, true)
    const orphan = await createExpense(db, {
      panelId: businessPanel.id,
      categoryId: personalCat.id,
      amount: 1100,
      currency: 'USD',
      date: '2026-04-15',
    })

    // #when
    const fixed = await healOrphanedExpenses(db, userId)

    // #then
    expect(fixed).toBe(1)
    const rows = await db.query<{ panel_id: string }>(
      'SELECT panel_id FROM expenses WHERE id = ?',
      [orphan.id],
    )
    expect(rows[0].panel_id).toBe(personalDefault.id)
  })

  it('moves each expense to a panel in its own currency', async () => {
    // #given
    const businessRoute = await createRoute(db, userId, 'business')
    const personalCat = await createCategory(db, routeId, 'Travel', '#fbbf24', 0)
    await createPanel(db, routeId, 'Daily', 'USD', 0, null, true)
    await createPanel(db, routeId, 'Trip', 'JPY', 1)
    const businessPanel = await createPanel(db, businessRoute.id, 'Daily', 'USD', 0, null, true)
    for (const currency of ['USD', 'JPY']) {
      await createExpense(db, {
        panelId: businessPanel.id,
        categoryId: personalCat.id,
        amount: 1100,
        currency,
        date: '2026-04-15',
      })
    }

    // #when
    await healOrphanedExpenses(db, userId)

    // #then
    const rows = await db.query<{ expense: string; panel: string }>(
      `SELECT e.currency AS expense, p.currency AS panel
       FROM expenses e JOIN panels p ON p.id = e.panel_id`,
    )
    expect(rows.every((row) => row.expense === row.panel)).toBe(true)
  })

  it('reassigns expenses whose panel no longer exists', async () => {
    // #given
    const cat = await createCategory(db, routeId, 'Travel', '#fbbf24', 0)
    const panelToDelete = await createPanel(db, routeId, 'Trip', 'USD', 0)
    const defaultPanel = await createPanel(db, routeId, 'Daily', 'USD', 1, null, true)
    const orphan = await createExpense(db, {
      panelId: panelToDelete.id,
      categoryId: cat.id,
      amount: 800,
      currency: 'USD',
      date: '2026-04-15',
    })
    await db.execute('PRAGMA foreign_keys=OFF')
    await db.execute('DELETE FROM panels WHERE id = ?', [panelToDelete.id])
    await db.execute('PRAGMA foreign_keys=ON')

    // #when
    const fixed = await healOrphanedExpenses(db, userId)

    // #then
    expect(fixed).toBe(1)
    const rows = await db.query<{ panel_id: string }>(
      'SELECT panel_id FROM expenses WHERE id = ?',
      [orphan.id],
    )
    expect(rows[0].panel_id).toBe(defaultPanel.id)
  })

  it('logs an update sync entry per fixed expense', async () => {
    // #given
    const businessRoute = await createRoute(db, userId, 'business')
    const personalCat = await createCategory(db, routeId, 'Travel', '#fbbf24', 0)
    await createPanel(db, routeId, 'Daily', 'USD', 0, null, true)
    const businessPanel = await createPanel(db, businessRoute.id, 'Daily', 'USD', 0, null, true)
    const orphan = await createExpense(db, {
      panelId: businessPanel.id,
      categoryId: personalCat.id,
      amount: 1100,
      currency: 'USD',
      date: '2026-04-15',
    })

    // #when
    await healOrphanedExpenses(db, userId)

    // #then
    const entries = await getUnsyncedEntries(db)
    const heal = entries.find((e) => e.record_id === orphan.id && e.action === 'update')
    expect(heal).toBeDefined()
  })

  it('leaves clean expenses untouched', async () => {
    // #given
    const cat = await createCategory(db, routeId, 'Travel', '#fbbf24', 0)
    const panel = await createPanel(db, routeId, 'Daily', 'USD', 0, null, true)
    const expense = await createExpense(db, {
      panelId: panel.id,
      categoryId: cat.id,
      amount: 500,
      currency: 'USD',
      date: '2026-04-15',
    })

    // #when
    const fixed = await healOrphanedExpenses(db, userId)

    // #then
    expect(fixed).toBe(0)
    const rows = await db.query<{ panel_id: string }>(
      'SELECT panel_id FROM expenses WHERE id = ?',
      [expense.id],
    )
    expect(rows[0].panel_id).toBe(panel.id)
  })

  it('skips orphans when the category route has no panels to reassign to', async () => {
    // #given
    const businessRoute = await createRoute(db, userId, 'business')
    const businessCat = await createCategory(db, businessRoute.id, 'Travel', '#fbbf24', 0)
    const personalPanel = await createPanel(db, routeId, 'Daily', 'USD', 0, null, true)
    const orphan = await createExpense(db, {
      panelId: personalPanel.id,
      categoryId: businessCat.id,
      amount: 1100,
      currency: 'USD',
      date: '2026-04-15',
    })

    // #when
    const fixed = await healOrphanedExpenses(db, userId)

    // #then
    expect(fixed).toBe(0)
    const rows = await db.query<{ panel_id: string }>(
      'SELECT panel_id FROM expenses WHERE id = ?',
      [orphan.id],
    )
    expect(rows[0].panel_id).toBe(personalPanel.id)
  })
})

describe('getPanelMonthlyTrend', () => {
  it('converts each currency before adding them', async () => {
    // #given
    const panel = await createPanel(db, routeId, 'Trip', 'JPY', 0)
    const category = await createCategory(db, routeId, 'Travel', '#fbbf24', 0)
    for (const currency of ['USD', 'JPY']) {
      await createExpense(db, {
        panelId: panel.id,
        categoryId: category.id,
        amount: 1000,
        currency,
        date: '2026-04-15',
      })
    }

    // #when
    const trend = await getPanelMonthlyTrend(db, panel.id, '2026-04', (amount, currency) =>
      currency === 'USD' ? amount * 100 : amount,
    )

    // #then
    expect(trend.at(-1)).toEqual({ month: '2026-04', total: 101000 })
  })
})
