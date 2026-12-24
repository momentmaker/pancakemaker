import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { format } from 'node:util'
import { createTestDatabase } from './test-db.js'
import { runMigrations } from './migrations.js'
import {
  createUser,
  createRoute,
  createPanel,
  createCategory,
  createExpense,
  createTag,
  addTagToExpense,
} from './queries.js'
import type { Database } from './interface.js'
import { changePanel } from './panel-changes.js'
import type { SyncPullEntry } from './sync-entry.js'
import { applyEntries, applyRemoteEntry } from './apply-entries.js'
import { applySeriesRules } from './series-rules.js'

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

  it('lists the entries that failed when asked', async () => {
    // #given
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const orphan = expenseEntry('exp-1', 'cat-missing')
    const failed: SyncPullEntry[] = []

    // #when
    const applied = await applyEntries(
      db,
      [orphan, entry('entry-cat-1', 'categories', { ...category, route_id: routeId })],
      new Set(),
      failed,
    )
    log.mockRestore()

    // #then
    expect([applied, failed]).toEqual([1, [orphan]])
  })

  it('never logs the payload of an entry it cannot parse', async () => {
    // #given
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const broken = { ...expenseEntry('exp-1', 'cat-1'), payload: 'Corner Cafe' }

    // #when
    await applyEntries(db, [broken], new Set())
    const logged = log.mock.calls.map((call) => format(...call)).join('\n')
    log.mockRestore()

    // #then
    expect(logged).toContain('id=exp-1 SyntaxError')
    expect(logged).not.toContain('Corner')
  })

  it('applies the other entries around a category delete it cannot parse', async () => {
    // #given
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const broken: SyncPullEntry = {
      ...entry('entry-delete', 'categories', { id: 'cat-gone' }),
      action: 'delete',
      payload: 'Corner Cafe',
    }
    const entries = [
      broken,
      entry('entry-cat-1', 'categories', { ...category, route_id: routeId }),
      expenseEntry('exp-1', 'cat-1'),
    ]

    // #when
    const applied = await applyEntries(db, entries, new Set())
    const logged = log.mock.calls.map((call) => format(...call)).join('\n')
    log.mockRestore()

    // #then
    expect(applied).toBe(2)
    expect(logged).toContain('id=cat-gone SyntaxError')
    expect(logged).not.toContain('Corner')
  })

  it('counts a category delete with a null payload as not applied', async () => {
    // #given
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const empty: SyncPullEntry = {
      ...entry('entry-delete', 'categories', { id: 'cat-gone' }),
      action: 'delete',
      payload: 'null',
    }
    const entries = [empty, entry('entry-cat-1', 'categories', { ...category, route_id: routeId })]

    // #when
    const applied = await applyEntries(db, entries, new Set())
    log.mockRestore()

    // #then
    expect(applied).toBe(1)
  })
})

describe('column names in an entry', () => {
  const otherSpellings = ['Color', '"color"', 'color ']

  const categoryEntry = (id: string, color: Record<string, unknown>): SyncPullEntry => {
    const { color: _plain, ...rest } = category
    return entry(`entry-${id}`, 'categories', { ...rest, id, route_id: routeId, ...color })
  }

  const colors = async (): Promise<unknown[]> =>
    (await db.query('SELECT id, color FROM categories ORDER BY id')).map((row) => [
      row.id,
      row.color,
    ])

  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it.each(otherSpellings)('skips a create that names %j and applies the rest', async (name) => {
    // #given
    const entries = [
      categoryEntry('cat-1', { [name]: '#111111' }),
      categoryEntry('cat-2', { color: '#222222' }),
    ]

    // #when
    const applied = await applyEntries(db, entries, new Set())

    // #then
    expect([applied, await colors()]).toEqual([1, [['cat-2', '#222222']]])
  })

  it.each(otherSpellings)('skips an update that names %j', async (name) => {
    // #given
    await applyEntries(db, [categoryEntry('cat-1', { color: '#111111' })], new Set())
    const update: SyncPullEntry = {
      ...entry('entry-2', 'categories', { id: 'cat-1', [name]: '#222222' }),
      action: 'update',
    }

    // #when
    const applied = await applyEntries(db, [update], new Set())

    // #then
    expect([applied, await colors()]).toEqual([0, [['cat-1', '#111111']]])
  })

  it('skips a generated expense that names a column another way', async () => {
    // #given
    const original = expenseEntry('exp-1', 'cat-1')
    const generated = entry('entry-2', 'expenses', {
      ...JSON.parse(original.payload),
      id: 'exp-2',
      source_expense_id: 'exp-1',
      recurrence_end_date: null,
      Description: 'Corner Cafe',
      generated: true,
    })

    // #when
    const applied = await applyEntries(
      db,
      [categoryEntry('cat-1', { color: '#111111' }), original, generated],
      new Set(),
    )

    // #then
    const expenses = await db.query('SELECT id FROM expenses')
    expect([applied, expenses]).toEqual([2, [{ id: 'exp-1' }]])
  })

  it('skips an expense whose deleted category names a column another way', async () => {
    // #given
    const { color, ...rest } = category
    const deleted: SyncPullEntry = {
      ...entry('entry-1', 'categories', {
        id: 'cat-1',
        reassignToCategoryId: null,
        group: { ...rest, route_id: routeId, Color: color },
      }),
      action: 'delete',
    }

    // #when
    const applied = await applyEntries(db, [expenseEntry('exp-1', 'cat-1'), deleted], new Set())

    // #then
    expect([applied, await colors()]).toEqual([1, []])
  })

  it('logs a skipped entry without the name it used', async () => {
    // #when
    await applyEntries(db, [categoryEntry('cat-1', { 'Corner Cafe': 1 })], new Set())

    // #then
    const logged = vi
      .mocked(console.log)
      .mock.calls.map((call) => format(...call))
      .join('\n')
    expect(logged).toContain('id=cat-1')
    expect(logged).not.toContain('Corner')
  })

  it('applies every column of every synced table', async () => {
    // #given
    const cat = await createCategory(db, routeId, 'Meals', '#fff', 0)
    const { id: expenseId } = await createExpense(db, {
      panelId,
      categoryId: cat.id,
      amount: 100,
      currency: 'USD',
      date: '2026-01-02',
      description: 'Corner Cafe',
    })
    const tag = await createTag(db, userId, 'trip')
    await addTagToExpense(db, expenseId, tag.id)
    await db.execute(
      `INSERT INTO receipts (id, content_type, byte_size, created_at, updated_at)
       VALUES ('receipt-1', 'image/jpeg', 10, '2026-01-02', '2026-01-02')`,
    )
    const tables = [
      'users',
      'routes',
      'categories',
      'panels',
      'tags',
      'expenses',
      'expense_tags',
      'receipts',
    ]
    const rowsOf = async (from: Database): Promise<Record<string, unknown>[][]> =>
      Promise.all(tables.map((table) => from.query(`SELECT * FROM ${table}`)))
    const rows = await rowsOf(db)
    const entries = tables.flatMap((table, i) =>
      rows[i].map((row) => entry(`entry-${table}`, table, row)),
    )
    const other = createTestDatabase()
    await runMigrations(other)

    // #when
    const applied = await applyEntries(other, entries, new Set())

    // #then
    expect([applied, await rowsOf(other)]).toEqual([entries.length, rows])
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

describe('applying a new default panel', () => {
  const panel = (id: string, isDefault: number): Record<string, unknown> => ({
    id,
    route_id: routeId,
    name: id,
    currency: 'USD',
    sort_order: 1,
    is_default: isDefault,
    created_at: '2026-01-02T00:00:00.000Z',
    updated_at: '2026-01-02T00:00:00.000Z',
  })

  async function defaultPanels(route: string): Promise<string[]> {
    const rows = await db.query<{ id: string }>(
      'SELECT id FROM panels WHERE is_default = 1 AND route_id = ?',
      [route],
    )
    return rows.map((row) => row.id)
  }

  it('leaves it as the only default of its route', async () => {
    // #given
    const otherRoute = (await createRoute(db, userId, 'business')).id
    const otherDefault = (await createPanel(db, otherRoute, 'Daily', 'USD', 0, null, true)).id

    // #when
    await applyEntries(db, [entry('e1', 'panels', panel('travel', 1))], new Set())

    // #then
    expect(await defaultPanels(routeId)).toEqual(['travel'])
    expect(await defaultPanels(otherRoute)).toEqual([otherDefault])
  })

  it('keeps the default when the new panel is not one', async () => {
    // #when
    await applyEntries(db, [entry('e1', 'panels', panel('travel', 0))], new Set())

    // #then
    expect(await defaultPanels(routeId)).toEqual([panelId])
  })

  it('keeps the newest choice when a device gets its own older entries back', async () => {
    // #given
    await applyEntries(db, [entry('e1', 'panels', panel('travel', 0))], new Set())
    await changePanel(db, userId, 'travel', { is_default: 1 })
    const [daily] = await db.query('SELECT * FROM panels WHERE id = ?', [panelId])

    // #when
    await applyEntries(
      db,
      [
        entry('e2', 'panels', { ...daily, is_default: 1 }),
        entry('e3', 'panels', panel('travel', 0)),
        {
          ...entry('e4', 'panels', { id: 'travel', is_default: 1 }),
          action: 'update',
        },
      ],
      new Set(),
    )

    // #then
    expect(await defaultPanels(routeId)).toEqual(['travel'])
  })
})

describe('a month with an extra charge of a series that moved to another day', () => {
  const MOVED = '2027-01-23'
  const OLD = '2027-01-03'
  let firstId: string
  let oldId: string

  beforeEach(async () => {
    const monthly = await createPanel(db, routeId, 'Bills', 'USD', 1, 'monthly')
    const bills = await createCategory(db, routeId, 'Bills', '#ffffff', 0)
    const add = async (
      date: string,
      recurrenceDay: number,
      sourceExpenseId?: string,
    ): Promise<string> => {
      const place = { panelId: monthly.id, categoryId: bills.id, sourceExpenseId }
      const values = { amount: 100, currency: 'USD', date, recurrenceDay }
      return (await createExpense(db, { ...place, ...values })).id
    }
    firstId = await add('2026-12-03', 23)
    oldId = await add(OLD, 3, firstId)
    await add(MOVED, 23, firstId)
  })

  async function shownInJanuary(): Promise<string[]> {
    const rows = await db.query<{ date: string }>(
      "SELECT date FROM expenses WHERE date LIKE '2027-01-%' AND deleted_at IS NULL ORDER BY date",
    )
    return rows.map((row) => row.date)
  }

  const at = '2027-01-24T00:00:00.000Z'

  it.each<[string, () => SyncPullEntry[]]>([
    [
      'receipt',
      () => [
        entry('entry-receipt', 'receipts', {
          id: 'receipt',
          expense_key: `${firstId}:${OLD}`,
          content_type: 'image/jpeg',
          byte_size: 1000,
          created_at: at,
          updated_at: at,
        }),
      ],
    ],
    [
      'tag',
      () => [
        entry('entry-tag', 'tags', { id: 'tag', user_id: userId, name: 'work', created_at: at }),
        {
          ...entry('entry-link', 'expense_tags', { expense_id: oldId, tag_id: 'tag' }),
          record_id: `${oldId}:tag`,
        },
      ],
    ],
    [
      'review',
      () => [
        entry('entry-review', 'expense_reviews', {
          id: `${firstId}:${OLD}`,
          buy_again: 'yes',
          updated_at: at,
        }),
      ],
    ],
  ])('shows the one that gets a %s', async (_name, entries) => {
    const appliedTables = new Set<string>()
    expect(await applyEntries(db, entries(), appliedTables)).toBe(entries().length)
    expect(await shownInJanuary()).toEqual([OLD])
    expect(appliedTables).toContain('expenses')
  })

  it('lists no expenses as changed when a receipt changes none', async () => {
    // #given
    await applySeriesRules(db)
    const receipt = entry('entry-receipt', 'receipts', {
      id: 'receipt',
      expense_key: null,
      content_type: 'image/jpeg',
      byte_size: 1000,
      created_at: at,
      updated_at: at,
    })

    // #when
    const appliedTables = new Set<string>()
    await applyEntries(db, [receipt], appliedTables)

    // #then
    expect([...appliedTables]).toEqual(['receipts'])
  })

  it.each([
    [23, MOVED],
    [null, OLD],
  ])('loses it before a series on day %s leaves its recurring panel', async (day, shown) => {
    await db.execute('UPDATE expenses SET recurrence_day = ? WHERE id = ?', [day, firstId])
    const move = { ...entry('entry-move', 'expenses', { id: firstId, panel_id: panelId }) }
    await applyEntries(db, [{ ...move, action: 'update' }], new Set())
    expect(await shownInJanuary()).toEqual([shown])
  })
})
