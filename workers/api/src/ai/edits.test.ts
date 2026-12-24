import { beforeEach, describe, expect, it } from 'vitest'
import { CATEGORY_COLORS } from '@pancakemaker/shared'
import type { Database } from '@pancakemaker/ledger/interface'
import { getTagsForExpenses, tagExpense } from '@pancakemaker/ledger/lenses'
import { runMigrations } from '@pancakemaker/ledger/migrations'
import {
  createCategory,
  createPanel,
  softDeleteExpense,
  updatePanel,
} from '@pancakemaker/ledger/queries'
import { createReceipt } from '@pancakemaker/ledger/receipts'
import { generateRecurringExpenses } from '@pancakemaker/ledger/recurring-generator'
import { saveNewExpense, type NewExpenseInput } from '@pancakemaker/ledger/save-expense'
import { seedDefaultData } from '@pancakemaker/ledger/seed'
import type { LogEntry } from '../lib/sync-log.js'
import { durableDatabase } from './durable-database.js'
import {
  canSave,
  deletedLikeAdditions,
  editResult,
  externalExpenseIds,
  MAX_ITEMS,
  planAdditions,
  planCategory,
  planDeletions,
  planUpdates,
  type EditContext,
  type EditPlan,
  type EditResult,
  type ExpenseChange,
  type NewCategory,
  type NewExpense,
} from './edits.js'
import { planChanges } from './plan-changes.js'
import { searchExpenses, type ExpenseView } from './reads.js'
import { createTestSqlStore } from './test-sql-store.js'

const NOTHING_KNOWN: EditContext = { earlierAdditions: new Map(), addedInBatch: new Set() }

let db: Database
let userId: string
let personal: Place
let business: Place

interface Place {
  routeId: string
  categoryId: string
  panelId: string
  monthlyPanelId: string
}

async function place(routeId: string): Promise<Place> {
  const [found] = await db.query<Place>(
    `SELECT c.route_id AS routeId, c.id AS categoryId,
            (SELECT id FROM panels WHERE route_id = c.route_id AND is_default = 1) AS panelId,
            (SELECT id FROM panels WHERE route_id = c.route_id AND recurrence_type = 'monthly')
              AS monthlyPanelId
     FROM categories c WHERE c.route_id = ? ORDER BY c.sort_order LIMIT 1`,
    [routeId],
  )
  return found
}

beforeEach(async () => {
  db = durableDatabase(createTestSqlStore())
  await runMigrations(db)
  const seed = await seedDefaultData(db, 'a@example.com')
  userId = seed.userId
  personal = await place(seed.personalRouteId)
  business = await place(seed.businessRouteId)
})

const AMOUNT_PROBLEM =
  'amount must be more than 0, in digits without commas, with a point before any decimals and at most two of them, like 12 or 12.50'

const REFUSED_CHARACTER =
  'A tag you add to an expense can’t contain ( ) " = | or !, because a spreadsheet could read an exported tag as a formula'

const coffee = (overrides: Partial<NewExpense> = {}): NewExpense => ({
  date: '2026-10-05',
  amount: '4.50',
  currency: 'USD',
  category_id: personal.categoryId,
  description: 'Coffee at Corner Cafe',
  ...overrides,
})

async function stored(
  overrides: Partial<NewExpenseInput> = {},
  tags: string[] = [],
): Promise<ExpenseView> {
  const { id } = await saveNewExpense(db, userId, {
    panelId: personal.panelId,
    categoryId: personal.categoryId,
    amount: 450,
    currency: 'USD',
    date: '2026-10-05',
    description: 'Coffee at Corner Cafe',
    ...overrides,
  })
  await tagExpense(db, userId, id, tags)
  return view(id)
}

async function view(id: string): Promise<ExpenseView> {
  const { expenses } = await searchExpenses(db, { limit: 100 })
  return expenses.find((expense) => expense.id === id)!
}

async function monthlySeries(): Promise<{ first: ExpenseView; charge: ExpenseView }> {
  const first = await stored({
    panelId: personal.monthlyPanelId,
    date: '2026-08-05',
    isRecurring: true,
    recurrenceType: 'monthly',
    recurrenceDay: 5,
  })
  await generateRecurringExpenses(db, '2026-10-20')
  const { expenses } = await searchExpenses(db, { from: '2026-09-05', to: '2026-09-05' })
  return { first: await view(first.id), charge: expenses[0] }
}

async function ended(
  work: (tx: Database) => Promise<EditPlan>,
): Promise<EditResult & { entries: LogEntry[] }> {
  const { result: plan, entries } = await planChanges(db, work)
  const result = canSave(plan)
    ? editResult(plan, 'saved', 'batch-1')
    : editResult(plan, 'nothing_saved', null)
  return { ...result, entries }
}

const adding = (items: NewExpense[], context: Partial<EditContext> = {}) =>
  ended((tx) => planAdditions(tx, userId, items, { ...NOTHING_KNOWN, ...context }))
const updating = (items: ExpenseChange[]) => ended((tx) => planUpdates(tx, userId, items))
const deleting = (items: { id: string; version: string }[]) =>
  ended((tx) => planDeletions(tx, userId, items))
const creating = (item: NewCategory) => ended((tx) => planCategory(tx, userId, item))

const messages = (result: EditResult): string[] => result.problems.map((problem) => problem.message)

const change = (
  expense: ExpenseView,
  values: Omit<ExpenseChange, 'id' | 'version'>,
): ExpenseChange => ({ id: expense.id, version: expense.version, ...values })

const daysOn = (date: string, days: number): string =>
  new Date(Date.parse(date) + days * 24 * 60 * 60 * 1000).toISOString().slice(0, 10)

describe('the number of items', () => {
  it.each([
    ['none', 0],
    ['more than 100', MAX_ITEMS + 1],
  ])('refuses %s', async (_name, count) => {
    // #given
    const items = Array.from({ length: count }, () => coffee())

    // #then
    await expect(adding(items)).rejects.toMatchObject({
      name: 'InvalidEditError',
      message: 'A call takes 1 to 100 items',
    })
  })

  it('takes 100 items with 20 tags each', async () => {
    // #given
    const items = Array.from({ length: MAX_ITEMS }, (_, item) =>
      coffee({
        external_id: `bank-${item}`,
        tags: Array.from({ length: 20 }, (_, tag) => `tag-${item}-${tag}`),
      }),
    )

    // #when
    const result = await adding(items, {
      addedInBatch: new Set(Array.from({ length: 900 }, (_, index) => `expense-${index}`)),
    })

    // #then
    expect([result.status, result.changes.length]).toEqual(['saved', 100])
    expect(result.changes[99].after?.tags).toHaveLength(20)
  })
})

describe('planAdditions', () => {
  it('shows and logs the expense as the app would save it', async () => {
    // #when
    const result = await adding([coffee({ tags: ['+Work', 'coffee', 'work'] })])

    // #then
    expect(result.changes).toEqual([
      {
        item: 0,
        type: 'expense',
        kind: 'added',
        id: expect.any(String),
        version: expect.any(String),
        before: null,
        after: {
          date: '2026-10-05',
          amount: '4.50',
          currency: 'USD',
          description: 'Coffee at Corner Cafe',
          category: 'Health',
          category_id: personal.categoryId,
          panel: 'Daily',
          panel_id: personal.panelId,
          route: 'personal',
          tags: ['coffee', 'work'],
        },
      },
    ])
    expect(result.entries.map((entry) => `${entry.table_name} ${entry.action}`)).toEqual([
      'expenses create',
      'tags create',
      'expense_tags create',
      'tags create',
      'expense_tags create',
    ])
  })

  it('trims the description, keeps a + in it, and takes a currency in lower case', async () => {
    // #when
    const { changes } = await adding([
      coffee({ description: '  Coffee +1 extra ', currency: 'usd' }),
      coffee({ description: '   ' }),
    ])

    // #then
    expect(changes.map(({ after }) => [after?.description, after?.currency, after?.tags])).toEqual([
      ['Coffee +1 extra', 'USD', []],
      [null, 'USD', []],
    ])
  })

  it('uses the first active one-time panel in the currency when the default has another', async () => {
    // #given
    await createPanel(db, personal.routeId, 'Euro Monthly', 'EUR', 3, 'monthly')
    const later = await createPanel(db, personal.routeId, 'Euro Later', 'EUR', 6)
    const wallet = await createPanel(db, personal.routeId, 'Euro Wallet', 'EUR', 5)

    // #when
    const { changes } = await adding([
      coffee({ currency: 'EUR' }),
      coffee({ currency: 'EUR', panel_id: later.id }),
    ])

    // #then
    expect(changes.map(({ after }) => after?.panel_id)).toEqual([wallet.id, later.id])
  })

  it('names the problem when no panel fits', async () => {
    // #when
    const result = await adding([coffee({ currency: 'EUR' })])

    // #then
    expect(messages(result)).toEqual([
      'This route has no active one-time panel in EUR. The person can add one in the app',
    ])
  })

  it.each([
    ['12', '12.00'],
    ['12.5', '12.50'],
    ['12.50', '12.50'],
    ['1250', '1250.00'],
  ])('reads the amount %s as %s', async (amount, expected) => {
    // #given
    const item = coffee({ amount })

    // #when
    const result = await adding([item])

    // #then
    expect(result.changes[0].after).toMatchObject({ amount: expected })
  })

  it.each<[string, Partial<NewExpense>, string]>([
    ['a day that doesn’t exist', { date: '2026-02-30' }, 'date must be a date like 2026-01-31'],
    ['another date format', { date: '10/05/2026' }, 'date must be a date like 2026-01-31'],
    ['zero', { amount: '0' }, AMOUNT_PROBLEM],
    ['less than zero', { amount: '-4.50' }, AMOUNT_PROBLEM],
    ['three decimals', { amount: '4.505' }, AMOUNT_PROBLEM],
    ['a decimal comma', { amount: '12,50' }, AMOUNT_PROBLEM],
    ['a comma that could group or be decimal', { amount: '1,250' }, AMOUNT_PROBLEM],
    ['a comma before a point', { amount: '1,250.00' }, AMOUNT_PROBLEM],
    ['words', { amount: 'four' }, AMOUNT_PROBLEM],
    ['a currency name', { currency: 'dollar' }, 'currency must be a code like USD'],
    [
      'a long description',
      { description: 'a'.repeat(501) },
      'description can have at most 500 characters',
    ],
    [
      'an unknown category',
      { category_id: 'gone' },
      'No category has this ID. Use get_overview to find it',
    ],
    ['an unknown panel', { panel_id: 'gone' }, 'No panel has this ID. Use get_overview to find it'],
    ['an empty external_id', { external_id: '  ' }, 'external_id must have 1 to 200 characters'],
    [
      'a long external_id',
      { external_id: 'a'.repeat(201) },
      'external_id must have 1 to 200 characters',
    ],
  ])('refuses %s', async (_name, overrides, message) => {
    // #when
    const result = await adding([coffee(overrides)])

    // #then
    expect(result).toMatchObject({
      status: 'nothing_saved',
      batch: null,
      changes: [],
      problems: [{ item: 0, message }],
    })
  })

  it.each([
    ['two words', ['two words']],
    ['an empty tag', ['+']],
    ['51 characters', ['a'.repeat(51)]],
    ['21 tags', Array.from({ length: 21 }, (_, index) => `tag-${index}`)],
  ])('refuses %s', async (_name, tags) => {
    // #then
    expect(messages(await adding([coffee({ tags })]))).toEqual([
      'A tag is one word of up to 50 characters, and an expense can have up to 20',
    ])
  })

  it.each(['(', ')', '"', '=', '|', '!'])('refuses a tag with %s', async (character) => {
    // #then
    expect(messages(await adding([coffee({ tags: ['work', `a${character}b`] })]))).toEqual([
      REFUSED_CHARACTER,
    ])
  })

  it('takes other characters in a tag', async () => {
    // #when
    const result = await adding([coffee({ tags: ['café', 'a+b', 'r&d', "o'clock", '50%'] })])

    // #then
    expect(result.changes[0].after?.tags).toHaveLength(5)
  })

  it('says what is wrong with a given panel', async () => {
    // #given
    const archived = await createPanel(db, personal.routeId, 'Old Wallet', 'USD', 7)
    await updatePanel(db, archived.id, { is_archived: 1 })
    const euro = await createPanel(db, personal.routeId, 'Euro Wallet', 'EUR', 5)

    // #when
    const result = await adding(
      [business.panelId, archived.id, personal.monthlyPanelId, euro.id].map((panel_id) =>
        coffee({ panel_id }),
      ),
    )

    // #then
    expect(messages(result)).toEqual([
      'This panel is in the other route. Use a panel in the category’s route',
      'This panel is archived. Use an active panel',
      'This panel repeats its expenses. Use a one-time panel',
      'This panel is in EUR, not USD. Use a panel in USD',
    ])
  })

  it('lists every problem of every item and shows no changes', async () => {
    // #when
    const result = await adding([
      coffee({ date: 'today', amount: '0' }),
      coffee(),
      coffee({ category_id: 'gone' }),
    ])

    // #then
    expect(result.problems.map(({ item, message }) => [item, message.split(' ')[0]])).toEqual([
      [0, 'date'],
      [0, 'amount'],
      [2, 'No'],
    ])
    expect(result.changes).toEqual([])
  })

  it('refuses an external_id that is twice in the call', async () => {
    // #when
    const result = await adding([
      coffee({ external_id: 'bank-1' }),
      coffee({ external_id: ' bank-1 ' }),
    ])

    // #then
    expect(result.problems).toEqual([
      { item: 1, message: 'external_id is used more than once in this call' },
    ])
  })
})

describe('external_id', () => {
  const withId = (overrides: Partial<NewExpense> = {}): NewExpense =>
    coffee({ external_id: 'bank-1', ...overrides })

  async function storedWithId(): Promise<ExpenseView> {
    const [id] = await externalExpenseIds(userId, [withId()])
    const expense = await stored({ id })
    await tagExpense(db, userId, id, ['old', 'kept'])
    return expense
  }

  it('gives the same expense the same ID, and another person’s another one', async () => {
    // #given
    const [mine] = await externalExpenseIds(userId, [withId()])
    const [theirs] = await externalExpenseIds('person-b', [withId()])

    // #then
    expect((await adding([withId()])).changes[0].id).toBe(mine)
    expect(theirs).not.toBe(mine)
  })

  it('skips an expense that was already added, whatever else is in the item', async () => {
    // #given
    const { id } = await storedWithId()

    // #when
    const result = await adding([withId({ category_id: 'gone' })])

    // #then
    expect(result).toMatchObject({
      changes: [],
      problems: [],
      possible_duplicates: [],
      skipped: [{ item: 0, id, reason: 'already_added' }],
    })
    expect(result.entries).toEqual([])
  })

  it('doesn’t bring back an expense that was deleted', async () => {
    // #given
    const { id } = await storedWithId()
    await softDeleteExpense(db, id)

    // #then
    expect((await adding([withId()])).skipped).toEqual([{ item: 0, id, reason: 'deleted' }])
  })

  it('doesn’t add an expense again that went for good with its category', async () => {
    // #given
    const [id] = await externalExpenseIds(userId, [withId()])

    // #then
    expect(
      (await adding([withId()], { earlierAdditions: new Map([[id, 'not_undone']]) })).skipped,
    ).toEqual([{ item: 0, id, reason: 'deleted' }])
  })

  it('adds an expense again that an undo removed for good with its category', async () => {
    // #given
    const [id] = await externalExpenseIds(userId, [withId()])

    // #when
    const result = await adding([withId()], { earlierAdditions: new Map([[id, 'undone']]) })

    // #then
    expect(result.changes).toMatchObject([{ kind: 'added', id }])
    expect(result.entries.map((entry) => entry.action)).toEqual(['create'])
  })

  it('brings back an expense that an undo removed, with the new values and tags', async () => {
    // #given
    const { id } = await storedWithId()
    await softDeleteExpense(db, id)

    // #when
    const result = await adding(
      [
        withId({
          amount: '5.25',
          date: '2026-10-06',
          category_id: business.categoryId,
          description: undefined,
          tags: ['kept', 'new'],
        }),
      ],
      { earlierAdditions: new Map([[id, 'undone']]) },
    )

    // #then
    expect(result.changes[0]).toMatchObject({
      kind: 'added',
      id,
      before: null,
      after: {
        amount: '5.25',
        date: '2026-10-06',
        description: null,
        route: 'business',
        panel_id: business.panelId,
        tags: ['kept', 'new'],
      },
    })
    const saved = result.entries.filter((entry) => entry.table_name === 'expenses')
    expect(saved.map((entry) => entry.action)).toEqual(['update'])
    expect(JSON.parse(saved[0].payload)).toMatchObject({
      id,
      amount: 525,
      currency: 'USD',
      description: null,
      deleted_at: null,
    })
  })
})

describe('possible duplicates', () => {
  // Deleting it also gives it another version.
  const asDeleted = (expense: ExpenseView): object => ({
    ...expense,
    version: expect.any(String),
    deleted: true,
  })

  it.each([
    ['5 days before', { date: '2026-09-30' }, 1],
    ['5 days after', { date: '2026-10-10' }, 1],
    ['6 days before', { date: '2026-09-29' }, 0],
    ['6 days after', { date: '2026-10-11' }, 0],
    ['another amount', { amount: 451 }, 0],
    ['another currency', { currency: 'EUR' }, 0],
  ])('looks at an expense with %s', async (_name, overrides, found) => {
    // #given
    const existing = await stored(overrides)

    // #when
    const result = await adding([coffee({ description: 'Something else' })])

    // #then
    expect(result.possible_duplicates).toEqual(found ? [{ item: 0, existing: [existing] }] : [])
    expect(result.changes).toHaveLength(1 - found)
  })

  it('gives at most 5, the closest dates first', async () => {
    // #given
    for (const days of [5, -4, 3, 0, -2, 1]) await stored({ date: daysOn('2026-10-05', days) })

    // #when
    const { possible_duplicates } = await adding([coffee()])

    // #then
    expect(possible_duplicates[0].existing.map((expense) => expense.date)).toEqual([
      '2026-10-05',
      '2026-10-06',
      '2026-10-03',
      '2026-10-08',
      '2026-10-01',
    ])
  })

  it.each([
    ['5 days before', { date: '2026-09-30' }, 1],
    ['6 days after', { date: '2026-10-11' }, 0],
    ['another amount', { amount: 451 }, 0],
    ['another currency', { currency: 'EUR' }, 0],
  ])('looks at a deleted expense with %s, and says it’s deleted', async (_name, values, found) => {
    // #given
    const existing = await stored(values)
    await softDeleteExpense(db, existing.id)

    // #when
    const { possible_duplicates } = await adding([coffee()])

    // #then
    expect(possible_duplicates).toEqual(found ? [{ item: 0, existing: [asDeleted(existing)] }] : [])
  })

  it('looks at a deleted charge of a series', async () => {
    // #given
    const { charge } = await monthlySeries()
    await softDeleteExpense(db, charge.id)

    // #then
    expect((await adding([coffee({ date: '2026-09-06' })])).possible_duplicates).toEqual([
      { item: 0, existing: [asDeleted(charge)] },
    ])
  })

  it('gives the deleted ones after all others', async () => {
    // #given
    for (const days of [0, 1, 2]) {
      await softDeleteExpense(db, (await stored({ date: daysOn('2026-10-05', days) })).id)
    }
    for (const days of [3, 4, 5]) await stored({ date: daysOn('2026-10-05', days) })

    // #when
    const { possible_duplicates } = await adding([coffee()])

    // #then
    expect(possible_duplicates[0].existing.map(({ date, deleted }) => [date, deleted])).toEqual([
      ['2026-10-08', undefined],
      ['2026-10-09', undefined],
      ['2026-10-10', undefined],
      ['2026-10-05', true],
      ['2026-10-06', true],
    ])
  })

  it('leaves out a deleted expense whose addition was undone, but not one that is back', async () => {
    // #given
    const { id } = await stored()
    const context: Partial<EditContext> = { earlierAdditions: new Map([[id, 'undone']]) }

    // #then
    expect((await adding([coffee()], context)).possible_duplicates).toHaveLength(1)
    await softDeleteExpense(db, id)
    expect((await adding([coffee()], context)).changes).toHaveLength(1)
  })

  it('includes a deleted expense that an AI added, when that wasn’t undone', async () => {
    // #given
    const { id } = await stored()
    await softDeleteExpense(db, id)

    // #when
    const { possible_duplicates } = await adding([coffee()], {
      earlierAdditions: new Map([[id, 'not_undone']]),
    })

    // #then
    expect(possible_duplicates).toMatchObject([{ existing: [{ id, deleted: true }] }])
  })

  it('leaves out the other items of the call', async () => {
    // #then
    expect((await adding([coffee(), coffee()])).changes).toHaveLength(2)
  })

  it('leaves out what was added earlier in the batch', async () => {
    // #given
    const { id } = await stored()

    // #then
    expect((await adding([coffee()], { addedInBatch: new Set([id]) })).changes).toHaveLength(1)
  })

  it('adds an item that is allowed', async () => {
    // #given
    await stored()
    await softDeleteExpense(db, (await stored()).id)

    // #then
    expect((await adding([coffee({ allow_duplicate: true })])).changes).toHaveLength(1)
  })

  it('are listed next to the problems of other items', async () => {
    // #given
    await stored()

    // #when
    const result = await adding([coffee(), coffee({ amount: '0' })])

    // #then
    expect([result.possible_duplicates[0].item, result.problems[0].item]).toEqual([0, 1])
  })
})

describe('deletedLikeAdditions', () => {
  it('finds the deleted expenses that could be one of the items, each once', async () => {
    // #given
    const near = await stored({ date: '2026-09-30' })
    const other = await stored({ amount: 1200, currency: 'EUR' })
    const far = await stored({ date: '2026-10-11' })
    const allowed = await stored({ amount: 777 })
    for (const { id } of [near, other, far, allowed]) await softDeleteExpense(db, id)
    await stored()

    // #when
    const found = await deletedLikeAdditions(db, [
      coffee(),
      coffee({ date: '2026-10-04' }),
      coffee({ amount: '12', currency: 'eur' }),
      coffee({ amount: '7.77', allow_duplicate: true }),
    ])

    // #then
    expect(found.sort()).toEqual([near.id, other.id].sort())
  })

  it('leaves out items that can’t be read', async () => {
    // #given
    await softDeleteExpense(db, (await stored()).id)

    // #then
    expect(
      await deletedLikeAdditions(db, [
        coffee({ date: 'October 5' }),
        coffee({ amount: '4,50' }),
        coffee({ currency: 'dollars' }),
      ]),
    ).toEqual([])
  })
})

describe('planUpdates', () => {
  it('shows only the fields that differ', async () => {
    // #given
    const expense = await stored()

    // #when
    const result = await updating([
      change(expense, { amount: '1200.00', date: '2026-10-05', tags: ['+Trip'] }),
    ])

    // #then
    expect(result.changes).toEqual([
      {
        item: 0,
        type: 'expense',
        kind: 'changed',
        id: expense.id,
        version: expect.any(String),
        before: { amount: '4.50', tags: [] },
        after: { amount: '1200.00', tags: ['trip'] },
      },
    ])
  })

  it('moves the expense to the other route’s panel with its category', async () => {
    // #given
    const expense = await stored({ currency: 'EUR' })
    const euro = await createPanel(db, business.routeId, 'Euro Wallet', 'EUR', 5)

    // #when
    const result = await updating([change(expense, { category_id: business.categoryId })])

    // #then
    expect(result.changes[0].after).toEqual({
      category: 'Hosting',
      category_id: business.categoryId,
      panel: 'Euro Wallet',
      panel_id: euro.id,
      route: 'business',
    })
  })

  it('keeps the panel when the new category is in the same route', async () => {
    // #given
    const wallet = await createPanel(db, personal.routeId, 'Wallet', 'USD', 5)
    const expense = await stored({ panelId: wallet.id })
    const other = await createCategory(db, personal.routeId, 'Cafes', '#38bdf8', 20)

    // #when
    const result = await updating([change(expense, { category_id: other.id })])

    // #then
    expect(result.changes[0].after).toEqual({ category: 'Cafes', category_id: other.id })
  })

  it.each([
    ['no panel fits', undefined, 'This route has no active one-time panel in EUR.'],
    ['its old panel is given', 'old', 'This panel is in the other route.'],
  ])('refuses a move to the other route when %s', async (_name, panel, message) => {
    // #given
    const expense = await stored({ currency: 'EUR' })

    // #when
    const result = await updating([
      change(expense, {
        category_id: business.categoryId,
        ...(panel && { panel_id: expense.panel_id }),
      }),
    ])

    // #then
    expect(messages(result)[0]).toContain(message)
  })

  it('lets an expense stay in an archived panel', async () => {
    // #given
    const wallet = await createPanel(db, personal.routeId, 'Wallet', 'USD', 5)
    const expense = await stored({ panelId: wallet.id })
    await updatePanel(db, wallet.id, { is_archived: 1 })

    // #when
    const result = await updating([change(expense, { amount: '9.00', panel_id: wallet.id })])

    // #then
    expect(result.changes[0].after).toEqual({ amount: '9.00' })
  })

  it.each<[string, string[] | undefined, string[]]>([
    ['removes all tags with an empty list', [], []],
    ['keeps the tags when they are left out', undefined, ['coffee', 'work']],
    ['replaces the tags', ['work', 'trip'], ['trip', 'work']],
  ])('%s', async (_name, tags, expected) => {
    // #given
    const expense = await stored({}, ['work', 'coffee'])

    // #when
    let kept: string[] | undefined
    await planChanges(db, async (tx) => {
      const values = { description: 'Coffee +1 extra', ...(tags && { tags }) }
      await planUpdates(tx, userId, [change(expense, values)])
      kept = (await getTagsForExpenses(tx, [expense.id])).get(expense.id)
    })

    // #then
    expect(kept ?? []).toEqual(expected)
  })

  it.each(['(', ')', '"', '=', '|', '!'])(
    'keeps a tag with %s that the expense has, but adds no new one',
    async (character) => {
      // #given
      const [has, other] = [`a${character}b`, `c${character}d`]
      const expense = await stored({}, [has])
      const without = await stored()

      // #when
      const kept = await updating([change(expense, { tags: [`+${has.toUpperCase()}`, 'trip'] })])
      const refused = await updating([
        change(expense, { tags: [has, other] }),
        change(without, { tags: [has] }),
      ])

      // #then
      expect(kept.changes[0].after).toEqual({ tags: [has, 'trip'] })
      expect(refused.problems).toEqual([
        { item: 0, message: REFUSED_CHARACTER },
        { item: 1, message: REFUSED_CHARACTER },
      ])
    },
  )

  it('keeps a + in the description and removes one that is empty', async () => {
    // #given
    const [first, second] = [await stored(), await stored()]

    // #when
    const result = await updating([
      change(first, { description: 'Coffee +1 extra' }),
      change(second, { description: ' ' }),
    ])

    // #then
    expect(result.changes.map(({ after }) => after)).toEqual([
      { description: 'Coffee +1 extra' },
      { description: null },
    ])
  })

  it('skips an update that changes nothing, and logs nothing', async () => {
    // #given
    const expense = await stored({}, ['work', 'coffee'])

    // #when
    const result = await updating([
      change(expense, {
        date: expense.date,
        amount: '4.5',
        description: ' Coffee at Corner Cafe ',
        category_id: expense.category_id,
        panel_id: expense.panel_id,
        tags: ['+Work', 'coffee'],
      }),
      change(await stored(), {}),
    ])

    // #then
    expect(result.skipped.map(({ item, reason }) => [item, reason])).toEqual([
      [0, 'no_change'],
      [1, 'no_change'],
    ])
    expect([result.changes, result.entries]).toEqual([[], []])
  })

  it('gives the current expense when the version is an older one', async () => {
    // #given
    const expense = await stored()

    // #when
    const result = await updating([{ ...change(expense, { amount: '9.00' }), version: 'older' }])

    // #then
    expect(result.problems).toEqual([
      {
        item: 0,
        message:
          'This expense changed since you read it. Look at current, and use its version if the change is still right',
        current: expense,
      },
    ])
  })

  it('asks for a shorter description when the stored one is too long', async () => {
    // #given
    const expense = await stored({ description: 'a'.repeat(501) })

    // #when
    const refused = await updating([change(expense, { amount: '0' })])
    const changed = await updating([
      change(expense, { amount: '9.00', description: 'a'.repeat(500) }),
    ])

    // #then
    expect(messages(refused)).toEqual([
      AMOUNT_PROBLEM,
      'The stored description has more than 500 characters, and the app can’t save it again. Give a description of at most 500 characters too',
    ])
    expect(changed.changes).toHaveLength(1)
  })

  it('skips an update that changes nothing when the stored description is too long', async () => {
    // #given
    const long = await stored({ description: 'a'.repeat(501) })
    const other = await stored()

    // #when
    const result = await updating([
      change(long, { amount: long.amount }),
      change(other, { amount: '9.00' }),
    ])

    // #then
    expect(result).toMatchObject({
      problems: [],
      skipped: [{ item: 0, id: long.id, reason: 'no_change' }],
      changes: [{ item: 1, id: other.id }],
    })
  })

  it('refuses an expense that is unknown, deleted or twice in the call', async () => {
    // #given
    const [deleted, twice] = [await stored(), await stored()]
    await softDeleteExpense(db, deleted.id)

    // #when
    const result = await updating([
      { id: 'gone', version: '1', amount: '9.00' },
      change(deleted, { amount: '9.00' }),
      change(twice, { amount: '9.00' }),
      change(twice, { description: 'Tea' }),
    ])

    // #then
    expect(result.problems).toEqual([
      {
        item: 0,
        message: 'No expense has this ID. It may have been deleted. Use search_expenses to find it',
      },
      {
        item: 1,
        message: 'No expense has this ID. It may have been deleted. Use search_expenses to find it',
      },
      { item: 3, message: 'This expense is in the call more than once' },
    ])
  })

  it('checks the new values as for a new expense', async () => {
    // #given
    const expense = await stored()

    // #when
    const result = await updating([
      change(expense, {
        date: 'today',
        amount: '0',
        description: 'a'.repeat(501),
        tags: ['two words'],
        category_id: 'gone',
        panel_id: 'gone',
      }),
    ])

    // #then
    expect(messages(result)).toHaveLength(6)
  })

  it('changes the amount of one charge of a series but not its date or panel', async () => {
    // #given
    const { charge } = await monthlySeries()
    const refused = 'Edit the amount, note, or category for a recurring expense.'

    // #then
    expect((await updating([change(charge, { amount: '9.00' })])).changes[0].after).toEqual({
      amount: '9.00',
    })
    expect(messages(await updating([change(charge, { date: '2026-09-06' })]))).toEqual([refused])
    expect(messages(await updating([change(charge, { panel_id: personal.panelId })]))).toEqual([
      refused,
    ])
  })

  it('leaves a charge of a series in its panel when the category is in the other route', async () => {
    // #given
    const { charge } = await monthlySeries()

    // #then
    expect(
      messages(await updating([change(charge, { category_id: business.categoryId })])),
    ).toEqual(['Choose a category in the destination panel’s route.'])
  })

  it('goes on with the next item after the app refuses one', async () => {
    // #given
    const { charge } = await monthlySeries()

    // #when
    const result = await updating([
      change(charge, { date: '2026-09-06' }),
      { id: 'gone', version: '1' },
    ])

    // #then
    expect(result.problems.map((problem) => problem.item)).toEqual([0, 1])
  })

  it('passes on an error that isn’t about the item', async () => {
    // #given
    const expense = await stored()
    const failing: Database = {
      ...db,
      transaction: (work) =>
        db.transaction((tx) =>
          work({
            ...tx,
            transaction: async () => {
              throw new Error('The disk is full')
            },
          }),
        ),
    }

    // #then
    await expect(
      planChanges(failing, (tx) => planUpdates(tx, userId, [change(expense, { amount: '9' })])),
    ).rejects.toThrow('The disk is full')
  })
})

describe('planDeletions', () => {
  it('shows the expense that goes, with its receipts', async () => {
    // #given
    const expense = await stored()
    await createReceipt(db, userId, {
      id: 'receipt-1',
      expenseKey: expense.id,
      contentType: 'image/jpeg',
      byteSize: 100,
    })

    // #when
    const result = await deleting([await view(expense.id)])

    // #then
    expect(result.changes).toMatchObject([
      {
        kind: 'deleted',
        id: expense.id,
        version: null,
        before: { amount: '4.50', receipts: ['receipt-1'] },
        after: null,
      },
    ])
    expect(result.entries.map((entry) => `${entry.table_name} ${entry.action}`)).toEqual([
      'receipts update',
      'expenses delete',
    ])
  })

  it('deletes one charge of a series but not the first of a running one', async () => {
    // #given
    const { first, charge } = await monthlySeries()

    // #then
    expect((await deleting([charge])).changes).toHaveLength(1)
    expect(messages(await deleting([first]))).toEqual([
      'This is the first charge of a series that still runs, so deleting it would stop the series. If the person wants that, stop it with update_recurring first',
    ])
  })

  it('refuses an older version, an unknown expense and one that is twice in the call', async () => {
    // #given
    const expense = await stored()

    // #when
    const result = await deleting([
      { id: expense.id, version: 'older' },
      { id: 'gone', version: '1' },
      expense,
    ])

    // #then
    expect(messages(result)).toEqual([
      'This expense changed since you read it. Look at current, and use its version if the change is still right',
      'No expense has this ID. It may have been deleted. Use search_expenses to find it',
      'This expense is in the call more than once',
    ])
  })
})

describe('planCategory', () => {
  it('gives it the first free color and the last place in the route', async () => {
    // #given
    const used = await db.query<{ color: string }>(
      'SELECT color FROM categories WHERE route_id = ?',
      [business.routeId],
    )
    const taken = new Set(used.map((row) => row.color))

    // #when
    const result = await creating({ route: 'business', name: ' Cafes ' })

    // #then
    const color = CATEGORY_COLORS.find((candidate) => !taken.has(candidate))
    expect(result.changes).toEqual([
      {
        item: 0,
        type: 'category',
        kind: 'added',
        id: expect.any(String),
        version: null,
        before: null,
        after: { name: 'Cafes', color, route: 'business' },
      },
    ])
    expect(result.entries).toHaveLength(1)
    expect(JSON.parse(result.entries[0].payload)).toMatchObject({
      id: result.changes[0].id,
      route_id: business.routeId,
      name: 'Cafes',
      color,
      sort_order: used.length,
    })
  })

  it('starts again with the first color when all are used', async () => {
    // #given
    for (const [index, color] of CATEGORY_COLORS.entries()) {
      await createCategory(db, personal.routeId, `Category ${index}`, color.toUpperCase(), index)
    }

    // #then
    const { changes } = await creating({ route: 'personal', name: 'Cafes' })
    expect(changes[0].after?.color).toBe(CATEGORY_COLORS[0])
  })

  it('refuses a name that is used in the route, and gives its ID', async () => {
    // #given
    const { id } = await createCategory(db, personal.routeId, 'Élan', '#38bdf8', 20)

    // #then
    expect(messages(await creating({ route: 'personal', name: 'élan' }))).toEqual([
      `This route already has the category Élan. Its ID is ${id}`,
    ])
    expect((await creating({ route: 'business', name: 'Élan' })).changes).toHaveLength(1)
  })

  it.each([
    ['an empty name', ' '],
    ['a name of 51 characters', 'a'.repeat(51)],
  ])('refuses %s', async (_name, name) => {
    // #then
    expect(messages(await creating({ route: 'personal', name }))).toEqual([
      'name must have 1 to 50 characters',
    ])
  })
})

describe('editResult', () => {
  it('leaves out the IDs of additions and every version in a preview', async () => {
    // #given
    const expense = await stored({ date: '2026-01-05' })
    const { result: added } = await planChanges(db, (tx) =>
      planAdditions(tx, userId, [coffee()], NOTHING_KNOWN),
    )
    const { result: changed } = await planChanges(db, (tx) =>
      planUpdates(tx, userId, [change(expense, { amount: '9.00' })]),
    )

    // #then
    const ids = [added, changed].map((plan) => {
      const { status, batch, changes } = editResult(plan, 'preview', null)
      return [status, batch, changes[0].id, changes[0].version]
    })
    expect(ids).toEqual([
      ['preview', null, null, null],
      ['preview', null, expense.id, null],
    ])
  })
})
