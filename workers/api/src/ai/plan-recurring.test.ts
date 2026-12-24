import { beforeEach, describe, expect, it } from 'vitest'
import type { Database } from '@pancakemaker/ledger/interface'
import { runMigrations } from '@pancakemaker/ledger/migrations'
import { createReceipt } from '@pancakemaker/ledger/receipts'
import { generateRecurringExpenses } from '@pancakemaker/ledger/recurring-generator'
import { saveNewExpense } from '@pancakemaker/ledger/save-expense'
import { seedDefaultData } from '@pancakemaker/ledger/seed'
import type { LogEntry } from '../lib/sync-log.js'
import { durableDatabase } from './durable-database.js'
import { canSave, editResult, planDeletions, type EditPlan, type EditResult } from './edits.js'
import { planChanges } from './plan-changes.js'
import { planRecurring, type RecurringChange } from './plan-recurring.js'
import { searchExpenses, type ExpenseView } from './reads.js'
import { createTestSqlStore } from './test-sql-store.js'

let db: Database
let userId: string

beforeEach(async () => {
  db = durableDatabase(createTestSqlStore())
  await runMigrations(db)
  userId = (await seedDefaultData(db, 'a@example.com')).userId
})

/** An expense from August 5 and, in a recurring panel, its charges until October 20, 2026. */
async function add(recurrence: 'monthly' | 'annual' | null, date = '2026-08-05'): Promise<void> {
  const [place] = await db.query<{ panelId: string; categoryId: string }>(
    `SELECT p.id AS panelId, c.id AS categoryId FROM panels p
     JOIN categories c ON c.route_id = p.route_id WHERE p.recurrence_type IS ? LIMIT 1`,
    [recurrence],
  )
  await saveNewExpense(db, userId, {
    ...place,
    amount: 1500,
    currency: 'USD',
    date,
    description: 'Example Hosting',
  })
  await generateRecurringExpenses(db, '2026-10-20')
}

async function chargeOf(date: string): Promise<ExpenseView> {
  const { expenses } = await searchExpenses(db, { from: date, to: date })
  return expenses[0]
}

type Values = Omit<RecurringChange, 'id' | 'version'>

const changeTo = ({ id, version }: ExpenseView, values: Values): RecurringChange => ({
  id,
  version,
  ...values,
})

async function changing(
  ...items: RecurringChange[]
): Promise<EditResult & { entries: LogEntry[] }> {
  return planned((tx) => planRecurring(tx, userId, items))
}

async function planned(
  work: (tx: Database) => Promise<EditPlan>,
): Promise<EditResult & { entries: LogEntry[] }> {
  const { result: plan, entries } = await planChanges(db, work)
  return { ...editResult(plan, canSave(plan) ? 'saved' : 'nothing_saved', null), entries }
}

const afterChanging = (...items: RecurringChange[]): Promise<void> =>
  db.transaction(async (tx) => {
    expect((await planRecurring(tx, userId, items)).problems).toEqual([])
  })

const messages = ({ problems }: EditResult): string[] => problems.map(({ message }) => message)

const sent = (entries: LogEntry[]): unknown[] =>
  entries.map(({ table_name, action, payload }) => [table_name, action, JSON.parse(payload)])

describe('planRecurring with a day', () => {
  it('moves the series of any of its charges', async () => {
    // #given
    await add('monthly')
    const first = await chargeOf('2026-08-05')

    // #when
    const result = await changing(changeTo(await chargeOf('2026-10-05'), { day: 23 }))

    // #then
    expect(result.changes).toEqual([
      {
        item: 0,
        type: 'expense',
        kind: 'changed',
        id: first.id,
        version: expect.not.stringMatching(first.version),
        before: { repeats_on_day: 5 },
        after: { repeats_on_day: 23 },
      },
    ])
  })

  it('sends only the day', async () => {
    // #given
    await add('monthly')
    const first = await chargeOf('2026-08-05')

    // #when
    const { entries } = await changing(changeTo(first, { day: 23 }))

    // #then
    expect(sent(entries)).toEqual([
      ['expenses', 'update', { id: first.id, recurrence_day: 23, updated_at: expect.any(String) }],
    ])
  })

  it('skips a series that repeats on that day already', async () => {
    await add('monthly')
    const charge = await chargeOf('2026-10-05')
    const { status, skipped } = await changing(changeTo(charge, { day: 5 }))
    expect([status, skipped]).toEqual([
      'nothing_saved',
      [{ item: 0, id: charge.id, reason: 'no_change' }],
    ])
  })

  it.each([0, 29, 2.5])('refuses day %d', async (day) => {
    await add('monthly')
    const result = await changing(changeTo(await chargeOf('2026-10-05'), { day }))
    expect(messages(result)).toEqual(['Choose a day from 1 to 28.'])
  })

  it('refuses an annual series', async () => {
    await add('annual')
    const result = await changing(changeTo(await chargeOf('2026-08-05'), { day: 23 }))
    expect(messages(result)).toEqual(['Only a monthly charge can move to another day.'])
  })

  it('refuses a stopped series', async () => {
    // #given
    await add('monthly')
    await afterChanging(changeTo(await chargeOf('2026-09-05'), { stop_after: true }))

    // #when
    const result = await changing(changeTo(await chargeOf('2026-09-05'), { day: 23 }))

    // #then
    expect(messages(result)).toEqual([
      'This series was stopped, so no more charges are added. Use delete_expenses for any that should go',
    ])
  })
})

describe('planRecurring with stop_after', () => {
  it('deletes the later charges and ends the series with this one', async () => {
    // #given
    await add('monthly')
    const [first, september, october] = [
      await chargeOf('2026-08-05'),
      await chargeOf('2026-09-05'),
      await chargeOf('2026-10-05'),
    ]

    // #when
    const result = await changing(changeTo(first, { stop_after: true }))

    // #then
    expect(result.changes).toMatchObject([
      { item: 0, kind: 'deleted', id: september.id, before: { date: '2026-09-05' }, after: null },
      { item: 0, kind: 'deleted', id: october.id, before: { date: '2026-10-05' }, after: null },
      {
        item: 0,
        kind: 'changed',
        id: first.id,
        before: { last_charge: null },
        after: { last_charge: '2026-08-05' },
      },
    ])
  })

  it('deletes the receipts of the later charges', async () => {
    // #given
    await add('monthly')
    const october = await chargeOf('2026-10-05')
    await createReceipt(db, userId, {
      id: 'receipt-1',
      expenseKey: `${(await chargeOf('2026-08-05')).id}:2026-10-05`,
      contentType: 'image/jpeg',
      byteSize: 100,
    })

    // #when
    const result = await changing(changeTo(await chargeOf('2026-09-05'), { stop_after: true }))

    // #then
    expect(result.changes[0]).toMatchObject({
      id: october.id,
      before: { receipts: ['receipt-1'] },
    })
    expect(result.entries.map((entry) => `${entry.table_name} ${entry.action}`)).toEqual([
      'receipts update',
      'expenses delete',
      'expenses update',
    ])
  })

  it('adds no charge after it', async () => {
    // #given
    await add('monthly')

    // #when
    await afterChanging(changeTo(await chargeOf('2026-10-05'), { stop_after: true }))

    // #then
    expect(await generateRecurringExpenses(db, '2027-03-20')).toBe(0)
  })

  it('stops an annual series', async () => {
    await add('annual')
    const result = await changing(changeTo(await chargeOf('2026-08-05'), { stop_after: true }))
    expect(result.changes).toMatchObject([{ after: { last_charge: '2026-08-05' } }])
  })

  it('skips a series that stopped after this charge already', async () => {
    // #given
    await add('monthly')
    await afterChanging(changeTo(await chargeOf('2026-09-05'), { stop_after: true }))
    const september = await chargeOf('2026-09-05')

    // #when
    const { skipped } = await changing(changeTo(september, { stop_after: true }))

    // #then
    expect(skipped).toEqual([{ item: 0, id: september.id, reason: 'no_change' }])
  })

  it('refuses a stopped series with later charges', async () => {
    // #given
    await add('monthly')
    await afterChanging(changeTo(await chargeOf('2026-09-05'), { stop_after: true }))

    // #when
    const result = await changing(changeTo(await chargeOf('2026-08-05'), { stop_after: true }))

    // #then
    expect(messages(result)).toEqual([
      'This series was stopped, so no more charges are added. Use delete_expenses for any that should go',
    ])
  })

  it('lets the first charge be deleted afterwards', async () => {
    // #given
    await add('monthly')
    await afterChanging(changeTo(await chargeOf('2026-08-05'), { stop_after: true }))
    const first = await chargeOf('2026-08-05')

    // #when
    const result = await planned((tx) => planDeletions(tx, userId, [first]))

    // #then
    expect(result.changes).toMatchObject([{ kind: 'deleted', id: first.id }])
  })
})

describe('planRecurring', () => {
  it.each<[string, Values]>([
    ['neither', {}],
    ['both', { day: 23, stop_after: true }],
    ['stop_after as false', { stop_after: false }],
  ])('refuses an item with %s', async (_name, values) => {
    await add('monthly')
    const result = await changing(changeTo(await chargeOf('2026-10-05'), values))
    expect(messages(result)).toEqual(['Give either day or stop_after: true'])
  })

  it('refuses an expense that doesn’t repeat', async () => {
    await add(null)
    const result = await changing(changeTo(await chargeOf('2026-08-05'), { day: 23 }))
    expect(messages(result)).toEqual(['This expense doesn’t repeat'])
  })

  it('refuses two items for one series', async () => {
    // #given
    await add('monthly')
    const items = [
      changeTo(await chargeOf('2026-08-05'), { day: 23 }),
      changeTo(await chargeOf('2026-09-05'), { stop_after: true }),
    ]

    // #then
    expect((await changing(...items)).problems).toEqual([
      { item: 1, message: 'This series is in the call more than once' },
    ])
  })

  it('refuses a charge that changed since it was read', async () => {
    // #given
    await add('monthly')
    const charge = await chargeOf('2026-10-05')

    // #then
    const result = await changing({ ...changeTo(charge, { day: 23 }), version: 'older' })
    expect(result.problems).toMatchObject([
      { message: expect.stringContaining('changed since you read it'), current: { id: charge.id } },
    ])
  })
})
