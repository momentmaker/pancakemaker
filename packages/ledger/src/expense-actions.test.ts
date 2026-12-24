import { beforeEach, describe, expect, it } from 'vitest'
import type { Database } from './interface.js'
import { createTestDatabase } from './test-db.js'
import { runMigrations } from './migrations.js'
import { seedDefaultData } from './seed.js'
import {
  createExpense,
  createPanel,
  getCategoriesByRoute,
  getPanelsByRoute,
  getRecentExpenses,
  searchExpenses,
} from './queries.js'
import { getTagsForExpenses, tagExpense } from './lenses.js'
import {
  duplicateExpense,
  editExpense,
  ExpenseEditError,
  getEditableExpense,
  removeExpense,
  removeRecurringSeries,
  type EditableExpense,
  type ExpenseEdit,
} from './expense-actions.js'

let db: Database
let userId: string
let personalRoute: string
let personalPanel: string
let personalCategory: string
let businessPanel: string
let businessCategory: string

beforeEach(async () => {
  db = createTestDatabase()
  await runMigrations(db)
  const seed = await seedDefaultData(db, 'expense@example.test')
  userId = seed.userId
  personalRoute = seed.personalRouteId
  personalPanel = (await getPanelsByRoute(db, personalRoute))[0].id
  personalCategory = (await getCategoriesByRoute(db, personalRoute))[0].id
  businessPanel = (await getPanelsByRoute(db, seed.businessRouteId))[0].id
  businessCategory = (await getCategoriesByRoute(db, seed.businessRouteId))[0].id
})

async function expense(description = 'Old receipt') {
  const row = await createExpense(db, {
    panelId: personalPanel,
    categoryId: personalCategory,
    amount: 1500,
    currency: 'USD',
    date: '2024-08-10',
    description,
  })
  return (await getEditableExpense(db, userId, row.id))!
}

function unchanged(original: EditableExpense): ExpenseEdit {
  return {
    panelId: original.panel_id,
    categoryId: original.category_id,
    amount: original.amount,
    date: original.date,
    description: original.description ?? '',
  }
}

describe('shared expense actions', () => {
  it('moves an expense across routes with the original currency and restores its previous state on Undo', async () => {
    const original = await expense()
    const result = await editExpense(db, userId, original, {
      panelId: businessPanel,
      categoryId: businessCategory,
      amount: 2500,
      description: 'New note +client-work',
      date: original.date,
    })
    expect(await getEditableExpense(db, userId, original.id)).toMatchObject({
      panel_id: businessPanel,
      category_id: businessCategory,
      amount: 2500,
      currency: 'USD',
      description: 'New note',
    })
    expect((await getTagsForExpenses(db, [original.id])).get(original.id)).toEqual(['client-work'])
    await result.undo()
    expect(await getEditableExpense(db, userId, original.id)).toMatchObject({
      panel_id: personalPanel,
      category_id: personalCategory,
      amount: 1500,
      description: 'Old receipt',
    })
    expect((await getTagsForExpenses(db, [original.id])).get(original.id) ?? []).toEqual([])
  })

  it('keeps a +word in the note as text when tags are not parsed', async () => {
    // #given
    const original = await expense()

    // #when
    await editExpense(
      db,
      userId,
      original,
      { ...unchanged(original), description: 'Coffee +1 extra' },
      { parseTags: false },
    )

    // #then
    expect((await getEditableExpense(db, userId, original.id))?.description).toBe('Coffee +1 extra')
    expect(await db.query('SELECT id FROM tags')).toEqual([])
  })

  it('reads a +word in the note as a tag by default', async () => {
    // #given
    const original = await expense()

    // #when
    await editExpense(db, userId, original, {
      ...unchanged(original),
      description: 'Coffee +1 extra',
    })

    // #then
    expect((await getEditableExpense(db, userId, original.id))?.description).toBe('Coffee extra')
    expect((await getTagsForExpenses(db, [original.id])).get(original.id)).toEqual(['1'])
  })

  it('throws an ExpenseEditError when the expense changed since it was opened', async () => {
    // #given
    const original = await expense()
    await editExpense(db, userId, original, { ...unchanged(original), amount: 1600 })

    // #when
    const error = await editExpense(db, userId, original, unchanged(original)).catch(
      (thrown: unknown) => thrown,
    )

    // #then
    expect(error).toBeInstanceOf(ExpenseEditError)
    expect(error).toMatchObject({
      name: 'ExpenseEditError',
      message: 'This expense changed. Open it again to see the latest version.',
    })
  })

  it('rejects a move that would reinterpret the amount as a different currency', async () => {
    const original = await expense()
    const euro = await createPanel(db, personalRoute, 'Euro Wallet', 'EUR', 4)
    await expect(
      editExpense(db, userId, original, {
        panelId: euro.id,
        categoryId: personalCategory,
        amount: 1500,
        date: original.date,
        description: 'Old receipt',
      }),
    ).rejects.toThrow('in USD')
    expect(await getEditableExpense(db, userId, original.id)).toEqual(original)
    expect(await db.query('SELECT id FROM sync_log')).toEqual([])
  })

  it('copies tags and literal imported notes, and reverses a duplicate or removal', async () => {
    const original = await expense('Supplier +literal')
    await tagExpense(db, userId, original.id, ['office', 'No-Receipt', 'not-duplicate'])
    const copy = await duplicateExpense(db, userId, original, personalPanel)
    const [duplicate] = await db.query<{ id: string; description: string }>(
      'SELECT id, description FROM expenses WHERE id != ?',
      [original.id],
    )
    expect(duplicate.description).toBe('Supplier +literal')
    expect((await getTagsForExpenses(db, [duplicate.id])).get(duplicate.id)).toEqual(['office'])
    await copy.undo()
    expect((await getEditableExpense(db, userId, duplicate.id))?.deleted_at).toBeTruthy()
    const removal = await removeExpense(db, userId, original)
    expect((await getEditableExpense(db, userId, original.id))?.deleted_at).toBeTruthy()
    await removal.undo()
    expect((await getEditableExpense(db, userId, original.id))?.deleted_at).toBeNull()
  })

  it('can stop a recurring series and undo the schedule change from the shared actions', async () => {
    const [, monthly] = await getPanelsByRoute(db, personalRoute)
    const template = await createExpense(db, {
      panelId: monthly.id,
      categoryId: personalCategory,
      amount: 1800,
      currency: 'USD',
      date: '2026-01-05',
    })
    const generated = await createExpense(db, {
      panelId: monthly.id,
      categoryId: personalCategory,
      amount: 1800,
      currency: 'USD',
      date: '2026-02-05',
      sourceExpenseId: template.id,
    })
    const occurrence = (await getEditableExpense(db, userId, generated.id))!
    const stop = await removeRecurringSeries(db, userId, occurrence)
    expect((await getEditableExpense(db, userId, template.id))?.recurrence_end_date).toBe(
      '2026-02-04',
    )
    expect((await getEditableExpense(db, userId, generated.id))?.deleted_at).toBeTruthy()
    await stop.undo()
    expect((await getEditableExpense(db, userId, template.id))?.recurrence_end_date).toBeNull()
    expect((await getEditableExpense(db, userId, generated.id))?.deleted_at).toBeNull()
  })
})

it('finds older expenses beyond the recent index and treats wildcard characters literally', async () => {
  const original = await expense('Supplier 10% delivery')
  await createExpense(db, {
    panelId: personalPanel,
    categoryId: personalCategory,
    amount: 1500,
    currency: 'USD',
    date: '2026-12-14',
    description: 'Supplier 100 delivery',
  })
  expect((await getRecentExpenses(db, userId, 1))[0].id).not.toBe(original.id)
  expect((await searchExpenses(db, userId, '10%')).map((row) => row.id)).toEqual([original.id])
  expect(await searchExpenses(db, 'another-user', 'Supplier')).toEqual([])
})
