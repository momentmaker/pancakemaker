import { beforeEach, describe, expect, it } from 'vitest'
import { findImportMatches, saveExpenseImport, undoExpenseImport } from './expense-import'
import { runMigrations } from '@pancakemaker/ledger/migrations'
import { createExpense, getCategoriesByRoute, getPanelsByRoute } from '@pancakemaker/ledger/queries'
import { seedDefaultData } from '@pancakemaker/ledger/seed'
import { createTestDatabase } from '@pancakemaker/ledger/test-db'
import type { DraftTransaction } from '../lib/expense-import'

const row: DraftTransaction = {
  date: '2026-03-04',
  description: 'Cafe + Bistro',
  amount: '4.25',
  currency: 'USD',
  source: 'row 2',
  type: 'purchase',
}

describe('imported expense batches', () => {
  let db: ReturnType<typeof createTestDatabase>
  let userId: string
  let panelId: string
  let categoryId: string

  beforeEach(async () => {
    db = createTestDatabase()
    await runMigrations(db)
    const account = await seedDefaultData(db, 'import@example.test')
    userId = account.userId
    const [panel] = await getPanelsByRoute(db, account.personalRouteId)
    const [category] = await getCategoriesByRoute(db, account.personalRouteId)
    panelId = panel.id
    categoryId = category.id
  })

  it('saves literal descriptions, queues sync, and undoes only the imported records', async () => {
    const original = await createExpense(db, {
      panelId,
      categoryId,
      amount: 900,
      currency: 'USD',
      date: row.date!,
    })
    const ids = await saveExpenseImport(db, userId, { panelId, categoryId }, [{ row }])
    expect(await db.query('SELECT description FROM expenses WHERE id = ?', ids)).toEqual([
      { description: 'Cafe + Bistro' },
    ])
    expect(await db.query('SELECT action FROM sync_log WHERE record_id = ?', ids)).toEqual([
      { action: 'create' },
    ])
    await undoExpenseImport(db, userId, ids)
    expect(await db.query('SELECT id FROM expenses WHERE deleted_at IS NULL')).toEqual([
      { id: original.id },
    ])
    expect(
      await db.query('SELECT action FROM sync_log WHERE record_id = ? ORDER BY id', ids),
    ).toEqual([{ action: 'create' }, { action: 'delete' }])
  })

  it('rolls back expenses and sync entries when a later selection fails', async () => {
    await expect(
      saveExpenseImport(db, userId, { panelId, categoryId }, [
        { row },
        { row: { ...row, currency: 'CAD' } },
      ]),
    ).rejects.toThrow('choose a panel in CAD')
    expect(await db.query('SELECT id FROM expenses')).toEqual([])
    expect(await db.query('SELECT id FROM sync_log')).toEqual([])
  })

  it('finds potential matches and rechecks for new duplicates at commit', async () => {
    const original = await createExpense(db, {
      panelId,
      categoryId,
      amount: 425,
      currency: 'USD',
      date: row.date!,
      description: 'Coffee',
    })
    expect([...(await findImportMatches(db, userId, [row])).values()].flat()).toMatchObject([
      { id: original.id, description: 'Coffee' },
    ])
    expect((await findImportMatches(db, 'other-user', [row])).size).toBe(0)
    await expect(saveExpenseImport(db, userId, { panelId, categoryId }, [{ row }])).rejects.toThrow(
      'matching amount',
    )
    expect(
      await saveExpenseImport(db, userId, { panelId, categoryId }, [
        { row, approvedMatchIds: [original.id] },
      ]),
    ).toHaveLength(1)
    await expect(
      saveExpenseImport(db, userId, { panelId, categoryId }, [
        { row, approvedMatchIds: [original.id] },
      ]),
    ).rejects.toThrow('matching amount')
  })

  it('requires separate approval for a matching row within one batch', async () => {
    const second = { ...row, description: 'Second coffee', source: 'row 3' }
    const destination = { panelId, categoryId }
    await expect(
      saveExpenseImport(db, userId, destination, [{ row }, { row: second }]),
    ).rejects.toThrow('matching amount')
    expect(await db.query('SELECT id FROM expenses')).toEqual([])
    await expect(
      saveExpenseImport(db, userId, destination, [
        { row },
        { row: second, allowEarlierDraft: true },
      ]),
    ).resolves.toHaveLength(2)
  })
})
