import { describe, it, expect, beforeEach } from 'vitest'
import { createTestDatabase } from '@pancakemaker/ledger/test-db'
import { runMigrations } from '@pancakemaker/ledger/migrations'
import {
  createUser,
  createRoute,
  createPanel,
  createCategory,
  createExpense,
  createTag,
  addTagToExpense,
} from '@pancakemaker/ledger/queries'
import type { Database } from '@pancakemaker/ledger/interface'
import type { SyncPullEntry } from './api-client.js'
import { applyEntries, applyRemoteEntry } from '@pancakemaker/ledger/apply-entries'

let db: Database
let routeId: string
let userId: string
let panelId: string

beforeEach(async () => {
  db = createTestDatabase()
  await runMigrations(db)
  const user = await createUser(db, 'test@example.com', 'USD')
  userId = user.id
  routeId = (await createRoute(db, user.id, 'personal')).id
  panelId = (await createPanel(db, routeId, 'Daily', 'USD', 0, null, true)).id
})

function entry(id: string, table: string, payload: Record<string, unknown>): SyncPullEntry {
  return {
    id,
    table_name: table,
    record_id: payload.id as string,
    action: 'create',
    payload: JSON.stringify(payload),
    local_timestamp: '2026-01-02T00:00:00.000Z',
    server_timestamp: '2026-01-02T00:00:00.000Z',
  }
}

function expenseEntry(id: string, categoryId: string): SyncPullEntry {
  return entry(`entry-${id}`, 'expenses', {
    id,
    panel_id: panelId,
    category_id: categoryId,
    amount: 100,
    currency: 'USD',
    date: '2026-01-02',
    is_recurring: 0,
    created_at: '2026-01-02T00:00:00.000Z',
    updated_at: '2026-01-02T00:00:00.000Z',
  })
}

const category = {
  id: 'cat-1',
  name: 'Remote',
  color: '#ffffff',
  sort_order: 0,
  created_at: '2026-01-02T00:00:00.000Z',
  updated_at: '2026-01-02T00:00:00.000Z',
}

describe('applyEntries', () => {
  it('applies a child listed before its parent by applying tables in priority order', async () => {
    // #given
    const entries = [
      expenseEntry('exp-1', 'cat-1'),
      entry('entry-cat-1', 'categories', { ...category, route_id: routeId }),
    ]

    // #when
    const applied = await applyEntries(db, entries, new Set())

    // #then
    expect(applied).toBe(2)
  })

  it('skips an entry that fails to apply and counts only the rest', async () => {
    // #given
    const entries = [
      entry('entry-cat-1', 'categories', { ...category, route_id: routeId }),
      expenseEntry('exp-orphan', 'missing-category'),
    ]

    // #when
    const applied = await applyEntries(db, entries, new Set())

    // #then
    expect(applied).toBe(1)
  })
})

describe('applyRemoteEntry for tag links', () => {
  it('removes a tag link deleted on another device', async () => {
    // #given
    const cat = await createCategory(db, routeId, 'Meals', '#fff', 0)
    const expense = await createExpense(db, {
      panelId,
      categoryId: cat.id,
      amount: 100,
      currency: 'USD',
      date: '2026-01-02',
    })
    const tag = await createTag(db, userId, 'japan-trip')
    await addTagToExpense(db, expense.id, tag.id)

    // #when
    await applyRemoteEntry(db, {
      id: 'e1',
      table_name: 'expense_tags',
      record_id: `${expense.id}:${tag.id}`,
      action: 'delete',
      payload: JSON.stringify({ expense_id: expense.id, tag_id: tag.id }),
      local_timestamp: '2026-01-02T00:00:00.000Z',
      server_timestamp: '2026-01-02T00:00:00.000Z',
    })

    // #then
    const links = await db.query('SELECT * FROM expense_tags')
    expect(links).toHaveLength(0)
  })
})

describe('applyRemoteEntry for expense deletes', () => {
  async function addExpense(): Promise<string> {
    const category = await createCategory(db, routeId, 'Food', '#ffffff', 0)
    const expense = await createExpense(db, {
      panelId,
      categoryId: category.id,
      amount: 500,
      currency: 'USD',
      date: '2026-01-02',
    })
    return expense.id
  }

  async function applyDelete(id: string): Promise<void> {
    await applyRemoteEntry(db, {
      table_name: 'expenses',
      record_id: id,
      action: 'delete',
      payload: JSON.stringify({ id }),
    })
  }

  async function stamps(id: string): Promise<Record<string, unknown>> {
    const [row] = await db.query('SELECT deleted_at, updated_at FROM expenses WHERE id = ?', [id])
    return row
  }

  it('deletes a live expense', async () => {
    // #given
    const id = await addExpense()

    // #when
    await applyDelete(id)

    // #then
    expect((await stamps(id)).deleted_at).not.toBeNull()
  })

  it('leaves an already deleted expense as it was', async () => {
    // #given
    const id = await addExpense()
    const before = {
      deleted_at: '2026-01-03T00:00:00.000Z',
      updated_at: '2026-01-03T00:00:00.000Z',
    }
    await db.execute('UPDATE expenses SET deleted_at = ?, updated_at = ? WHERE id = ?', [
      before.deleted_at,
      before.updated_at,
      id,
    ])

    // #when
    await applyDelete(id)

    // #then
    expect(await stamps(id)).toEqual(before)
  })
})
