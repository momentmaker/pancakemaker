import { describe, it, expect, beforeEach } from 'vitest'
import { createTestDatabase } from './test-db.js'
import { migrations, runMigrations } from './migrations.js'
import { createExpense } from './queries.js'
import { generateRecurringExpenses } from './recurring-generator.js'
import { seedDefaultData } from './seed.js'
import type { Database } from './interface.js'

describe('migrations', () => {
  let db: Database

  beforeEach(() => {
    db = createTestDatabase()
  })

  it('creates all tables on first run', async () => {
    const count = await runMigrations(db)
    expect(count).toBe(8)

    const tables = await db.query<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type='table' ORDER BY name",
    )
    const tableNames = tables.map((t) => t.name)

    expect(tableNames).toContain('users')
    expect(tableNames).toContain('routes')
    expect(tableNames).toContain('categories')
    expect(tableNames).toContain('panels')
    expect(tableNames).toContain('expenses')
    expect(tableNames).toContain('expense_reviews')
    expect(tableNames).toContain('receipts')
    expect(tableNames).toContain('tags')
    expect(tableNames).toContain('expense_tags')
    expect(tableNames).toContain('exchange_rates')
    expect(tableNames).toContain('sync_log')
    expect(tableNames).toContain('schema_migrations')
  })

  it('is idempotent - skips already applied migrations', async () => {
    await runMigrations(db)
    const count = await runMigrations(db)
    expect(count).toBe(0)
  })

  it('records applied migrations in schema_migrations', async () => {
    await runMigrations(db)

    const records = await db.query<{ version: number; name: string }>(
      'SELECT version, name FROM schema_migrations',
    )
    expect(records).toHaveLength(8)
    expect(records[0].version).toBe(1)
    expect(records[0].name).toBe('initial-schema')
    expect(records[1].version).toBe(2)
    expect(records[1].name).toBe('recurring-templates-and-panel-flags')
    expect(records[2].version).toBe(3)
    expect(records[2].name).toBe('panel-based-recurrence')
    expect(records[3].version).toBe(4)
    expect(records[3].name).toBe('ensure-recurring-templates-table')
    expect(records[4]).toMatchObject({ version: 5, name: 'expense-reviews' })
  })

  it('creates indexes', async () => {
    await runMigrations(db)

    const indexes = await db.query<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type='index' AND name LIKE 'idx_%' ORDER BY name",
    )
    const indexNames = indexes.map((i) => i.name)

    expect(indexNames).toContain('idx_expenses_panel_id')
    expect(indexNames).toContain('idx_expenses_category_id')
    expect(indexNames).toContain('idx_expenses_date')
    expect(indexNames).toContain('idx_categories_route_id')
    expect(indexNames).toContain('idx_panels_route_id')
    expect(indexNames).toContain('idx_sync_log_synced_at')
    expect(indexNames).toContain('idx_exchange_rates_lookup')
    expect(indexNames).toContain('idx_expenses_category_date')
    expect(indexNames).toContain('idx_expenses_source')
  })

  it('enforces foreign key constraints', async () => {
    await runMigrations(db)

    await expect(
      db.execute(
        "INSERT INTO routes (id, user_id, type, created_at, updated_at) VALUES ('r1', 'nonexistent', 'personal', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')",
      ),
    ).rejects.toThrow()
  })

  it.each([1, 2, 3, 4, 5])('adds receipts to a database left at version %i', async (version) => {
    // #given
    await db.execute(
      'CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)',
    )
    for (const migration of migrations.filter((m) => m.version <= version)) {
      await db.execute(migration.sql)
      await db.execute('INSERT INTO schema_migrations VALUES (?, ?, ?)', [
        migration.version,
        migration.name,
        '',
      ])
    }

    // #when
    await runMigrations(db)

    // #then
    expect(await db.query('SELECT * FROM receipts')).toEqual([])
  })

  it('logs occurrences generated before they were synced', async () => {
    // #given
    await runMigrations(db)
    const { userId, personalRouteId } = await seedDefaultData(db, 'user@example.com')
    const [panel] = await db.query<{ id: string }>(
      "SELECT id FROM panels WHERE route_id = ? AND recurrence_type = 'monthly'",
      [personalRouteId],
    )
    const [category] = await db.query<{ id: string }>(
      'SELECT id FROM categories WHERE route_id = ? LIMIT 1',
      [personalRouteId],
    )
    const root = await createExpense(db, {
      panelId: panel.id,
      categoryId: category.id,
      amount: 5000,
      currency: 'USD',
      date: '2026-10-05',
    })
    await generateRecurringExpenses(db, '2026-11-22')
    await db.execute('UPDATE expenses SET deleted_at = ? WHERE source_expense_id IS NOT NULL', [
      '2026-11-23T00:00:00.000Z',
    ])
    await db.execute('DELETE FROM sync_log')
    await db.execute('DELETE FROM schema_migrations WHERE version = 8')

    // #when
    await runMigrations(db)

    // #then
    const entries = await db.query<{ id: string; user_id: string; payload: string }>(
      "SELECT * FROM sync_log WHERE table_name = 'expenses' AND action = 'create'",
    )
    expect(
      entries.map((entry) => ({ ...JSON.parse(entry.payload), userId: entry.user_id })),
    ).toMatchObject([
      {
        source_expense_id: root.id,
        date: '2026-11-05',
        deleted_at: '2026-11-23T00:00:00.000Z',
        generated: 'before-update',
        userId,
      },
    ])
    expect(entries[0].id).toMatch(/^\d{13}-\d{6}-/)
  })
})
