import { describe, it, expect, beforeEach, vi } from 'vitest'
import { parseAmount } from '@pancakemaker/ledger/amount'
import type { Database } from '@pancakemaker/ledger/interface'
import { tagExpense } from '@pancakemaker/ledger/lenses'
import { runMigrations } from '@pancakemaker/ledger/migrations'
import { createCategory, softDeleteExpense } from '@pancakemaker/ledger/queries'
import { changeReceipt, createReceipt } from '@pancakemaker/ledger/receipts'
import { generateRecurringExpenses } from '@pancakemaker/ledger/recurring-generator'
import { saveNewExpense, type NewExpenseInput } from '@pancakemaker/ledger/save-expense'
import { seedDefaultData } from '@pancakemaker/ledger/seed'
import { createTestD1 } from '../test-d1.js'
import { durableDatabase } from './durable-database.js'
import { InvalidFilterError, NothingSyncedError } from './errors.js'
import { logReader, refreshCopy } from './ledger-copy.js'
import {
  getOverview,
  getReceiptDetails,
  getTotals,
  listTrayReceipts,
  searchExpenses,
  type ExpenseFilter,
  type ExpenseView,
  type TotalsQuery,
  type TrayQuery,
} from './reads.js'
import { firstDevice, testPerson } from './test-device.js'
import { createTestSqlStore } from './test-sql-store.js'

type Route = 'personal' | 'business'

let db: Database
let userId: string

async function emptyDatabase(): Promise<Database> {
  const empty = durableDatabase(createTestSqlStore())
  await runMigrations(empty)
  return empty
}

beforeEach(async () => {
  db = await emptyDatabase()
  ;({ userId } = await seedDefaultData(db, 'a@example.com'))
})

async function routeId(type: Route): Promise<string> {
  const [{ id }] = await db.query<{ id: string }>('SELECT id FROM routes WHERE type = ?', [type])
  return id
}

async function panelId(route: Route, name = 'Daily'): Promise<string> {
  const [{ id }] = await db.query<{ id: string }>(
    'SELECT p.id FROM panels p JOIN routes r ON r.id = p.route_id WHERE r.type = ? AND p.name = ?',
    [route, name],
  )
  return id
}

async function categoryId(route: Route, name: string): Promise<string> {
  const [{ id }] = await db.query<{ id: string }>(
    'SELECT c.id FROM categories c JOIN routes r ON r.id = c.route_id WHERE r.type = ? AND c.name = ?',
    [route, name],
  )
  return id
}

async function firstCategory(route: Route, offset = 0): Promise<string> {
  const [{ id }] = await db.query<{ id: string }>(
    `SELECT c.id FROM categories c JOIN routes r ON r.id = c.route_id
     WHERE r.type = ? ORDER BY c.sort_order LIMIT 1 OFFSET ?`,
    [route, offset],
  )
  return id
}

async function add(input: Partial<NewExpenseInput> = {}, route: Route = 'personal') {
  return saveNewExpense(db, userId, {
    panelId: await panelId(route),
    categoryId: await firstCategory(route),
    amount: 1250,
    currency: 'USD',
    date: '2026-10-05',
    ...input,
  })
}

async function addMonthly(input: Partial<NewExpenseInput> = {}) {
  return add({
    panelId: await panelId('personal', 'Monthly'),
    date: '2026-08-05',
    isRecurring: true,
    recurrenceType: 'monthly',
    recurrenceDay: 5,
    ...input,
  })
}

function addReceipt(id: string, expenseKey: string | null, addedAt = '2026-10-05T10:00:00.000Z') {
  return createReceipt(db, userId, {
    id,
    expenseKey,
    contentType: 'image/jpeg',
    byteSize: 100,
    addedAt,
  })
}

async function found(filter: ExpenseFilter = {}): Promise<(string | null)[]> {
  const page = await searchExpenses(db, filter)
  return page.expenses.map((expense) => expense.description).sort()
}

async function everything(filter: ExpenseFilter = {}): Promise<ExpenseView[]> {
  const expenses: ExpenseView[] = []
  let cursor: string | undefined
  do {
    const page = await searchExpenses(db, { ...filter, cursor })
    expenses.push(...page.expenses)
    cursor = page.next_cursor ?? undefined
  } while (cursor)
  return expenses
}

describe('searchExpenses', () => {
  beforeEach(async () => {
    await add({ description: 'Coffee +Trip', amount: 450, date: '2026-09-01' })
    await add({ description: 'Train', amount: 2000, currency: 'EUR', date: '2026-10-15' })
    await add({ description: 'Paper', amount: 1200, date: '2026-11-20' }, 'business')
    const lunch = await add({ description: 'Lunch', amount: 1800, date: '2026-10-05' })
    await addReceipt('receipt-lunch', lunch.id)
  })

  it.each<[string, ExpenseFilter, string[]]>([
    ['from', { from: '2026-10-15' }, ['Paper', 'Train']],
    ['to', { to: '2026-10-05' }, ['Coffee', 'Lunch']],
    ['text', { text: 'RAI' }, ['Train']],
    ['min_amount', { min_amount: '18.00' }, ['Lunch', 'Train']],
    ['max_amount', { max_amount: '12' }, ['Coffee', 'Paper']],
    ['currency', { currency: 'eur' }, ['Train']],
    ['route', { route: 'business' }, ['Paper']],
    ['tag', { tag: 'TRIP' }, ['Coffee']],
    ['tag written with a +', { tag: '+Trip' }, ['Coffee']],
    ['a bare +', { tag: '+' }, []],
    ['from and to on one day', { from: '2026-10-05', to: '2026-10-05' }, ['Lunch']],
    ['equal min_amount and max_amount', { min_amount: '18', max_amount: '18.00' }, ['Lunch']],
    ['has_receipt true', { has_receipt: true }, ['Lunch']],
    ['has_receipt false', { has_receipt: false }, ['Coffee', 'Paper', 'Train']],
    ['from and to', { from: '2026-10-01', to: '2026-10-31' }, ['Lunch', 'Train']],
    ['route and max_amount', { route: 'personal', max_amount: '18' }, ['Coffee', 'Lunch']],
    [
      'empty text filters',
      { text: '', tag: '', from: '', cursor: '' },
      ['Coffee', 'Lunch', 'Paper', 'Train'],
    ],
  ])('filters by %s', async (_name, filter, expected) => {
    // #when
    const descriptions = await found(filter)

    // #then
    expect(descriptions).toEqual(expected)
  })

  it('filters by category and by panel', async () => {
    // #given
    const category = await firstCategory('business')
    const panel = await panelId('business')

    // #when
    const byCategory = await found({ category_id: category })
    const byPanel = await found({ panel_id: panel })

    // #then
    expect(byCategory).toEqual(['Paper'])
    expect(byPanel).toEqual(['Paper'])
  })

  it('matches % and _ in the text as themselves', async () => {
    // #given
    await add({ description: '100% juice' })
    await add({ description: 'snake_case book' })

    // #when
    const percent = await found({ text: '%' })
    const underscore = await found({ text: '_' })

    // #then
    expect(percent).toEqual(['100% juice'])
    expect(underscore).toEqual(['snake_case book'])
  })

  describe('by words in the text', () => {
    beforeEach(async () => {
      await add({ description: 'Coffee at Corner Cafe' })
      await add({ description: 'CAFÉ NOIR' })
      await add({ description: 'Études de Chopin' })
      await add({ description: 'Éléphant bleu' })
    })

    it.each<[string, string, string[]]>([
      ['two words with others between them', 'coffee cafe', ['Coffee at Corner Cafe']],
      ['words in another order', 'cafe corner coffee', ['Coffee at Corner Cafe']],
      ['a word inside a longer one', 'orne', ['Coffee at Corner Cafe']],
      ['words with extra spaces', '  corner   cafe ', ['Coffee at Corner Cafe']],
      ['a word that is missing', 'coffee tea', []],
      ['an accent written as a capital', 'café', ['CAFÉ NOIR']],
      ['a capital accent at the start', 'études', ['Études de Chopin']],
      ['a word with both kinds of accent, as written', 'Éléphant', ['Éléphant bleu']],
      ['% beside a letter', 'c%e', []],
      ['_ beside a letter', 'c_fe', []],
    ])('handles %s', async (_name, text, expected) => {
      expect(await found({ text })).toEqual(expected)
    })

    it.each(['électricité', 'Électricité', 'ÉLECTRICITÉ'])(
      'finds an accented word in every usual case when asked for %s',
      async (text) => {
        // #given
        await add({ description: 'Facture électricité' })
        await add({ description: 'Électricité EDF' })
        await add({ description: 'ÉLECTRICITÉ' })

        // #then
        expect(await found({ text })).toEqual([
          'Facture électricité',
          'ÉLECTRICITÉ',
          'Électricité EDF',
        ])
      },
    )

    it.each(['l', 'L'].flatMap((l) => ["'", '’'].map((mark) => `${l}${mark}été`)))(
      'finds an accented word after an apostrophe in every usual case when asked for %s',
      async (text) => {
        // #given
        const mark = text[1]
        await add({ description: `Marché de l${mark}été` })
        await add({ description: `L${mark}Été indien` })
        await add({ description: `L${mark}ÉTÉ` })

        // #then
        expect((await found({ text })).sort()).toEqual([
          `L${mark}ÉTÉ`,
          `L${mark}Été indien`,
          `Marché de l${mark}été`,
        ])
      },
    )

    it.each(['éco-épicerie', 'Éco-épicerie', 'ÉCO-ÉPICERIE'])(
      'finds an accented word with a hyphen in every usual case when asked for %s',
      async (text) => {
        // #given
        await add({ description: 'Une éco-épicerie' })
        await add({ description: 'Éco-épicerie du coin' })
        await add({ description: 'Éco-Épicerie' })
        await add({ description: 'ÉCO-ÉPICERIE' })

        // #then
        expect((await found({ text })).sort()).toEqual([
          'Une éco-épicerie',
          'ÉCO-ÉPICERIE',
          'Éco-Épicerie',
          'Éco-épicerie du coin',
        ])
      },
    )

    it('takes only spaces as no text', async () => {
      expect(await found({ text: '   ' })).toHaveLength(8)
    })

    it('takes 16 words together with every other filter', async () => {
      // #given
      const query = vi.spyOn(db, 'query')
      const everyFormDiffers = 'éÉé-é'

      // #when
      const page = await searchExpenses(db, {
        text: Array(16).fill(everyFormDiffers).join(' '),
        from: '2026-01-01',
        to: '2026-12-31',
        min_amount: '1',
        max_amount: '2',
        currency: 'USD',
        category_id: 'c',
        panel_id: 'p',
        route: 'personal',
        tag: 'trip',
        has_receipt: true,
        cursor: '2026-10-05|x',
      })

      // #then
      expect(page.expenses).toEqual([])
      expect(Math.max(...query.mock.calls.map(([, values]) => values?.length ?? 0))).toBe(92)
    })

    it('refuses more than 16 words', async () => {
      await expect(found({ text: Array(17).fill('a').join(' ') })).rejects.toMatchObject({
        name: 'InvalidFilterError',
        message: 'text can have at most 16 words',
      })
    })
  })

  it('describes an expense', async () => {
    // #given
    const saved = await add({ description: 'Beans +Zeta +alpha', amount: 123450 }, 'business')
    await addReceipt('receipt-beans', saved.id)

    // #when
    const page = await searchExpenses(db, { text: 'Beans' })

    // #then
    expect(page.expenses).toEqual([
      {
        id: saved.id,
        date: '2026-10-05',
        amount: '1234.50',
        currency: 'USD',
        description: 'Beans',
        category: expect.any(String),
        category_id: saved.category_id,
        panel: 'Daily',
        panel_id: saved.panel_id,
        route: 'business',
        tags: ['alpha', 'zeta'],
        recurring: false,
        receipts: ['receipt-beans'],
        version: expect.stringMatching(/^[\da-f-]{16}$/),
      },
    ])
  })

  it.each([
    [-1200, '-12.00'],
    [-5, '-0.05'],
    [7, '0.07'],
    [0, '0.00'],
  ])('writes %i hundredths as %s', async (amount, expected) => {
    // #given
    await add({ description: 'Refund', amount, currency: 'JPY' })

    // #when
    const page = await searchExpenses(db, { text: 'Refund' })

    // #then
    expect(page.expenses[0].amount).toBe(expected)
  })

  it('pages through expenses on one date without repeating or skipping', async () => {
    // #given
    for (const name of ['One', 'Two', 'Three']) await add({ description: name, date: '2026-12-01' })

    // #when
    const seen = await everything({ from: '2026-12-01', limit: 1 })

    // #then
    expect(seen.map((expense) => expense.description).sort()).toEqual(['One', 'Three', 'Two'])
  })

  it('has no next page when the last one is exactly full', async () => {
    // #when
    const page = await searchExpenses(db, { limit: 4 })

    // #then
    expect(page.next_cursor).toBeNull()
  })

  it('returns 50 at first and at most 100 with their tags and receipts', async () => {
    // #given
    for (let i = 0; i < 101; i++) await add({ description: `Bulk +bulk`, date: '2027-01-01' })

    // #when
    const usual = await searchExpenses(db, {})
    const most = await searchExpenses(db, { limit: 100 })

    // #then
    expect(usual.expenses).toHaveLength(50)
    expect(most.expenses).toHaveLength(100)
    expect(most.expenses.every((expense) => expense.tags[0] === 'bulk')).toBe(true)
  })

  it('leaves out a deleted expense', async () => {
    // #given
    const gone = await add({ description: 'Gone +trip' })

    // #when
    await softDeleteExpense(db, gone.id)

    // #then
    expect(await found()).not.toContain('Gone')
  })

  it('counts an expense in an archived panel', async () => {
    // #when
    await db.execute('UPDATE panels SET is_archived = 1')

    // #then
    expect(await found()).toHaveLength(4)
    const { groups } = await getTotals(db, { group_by: 'route' })
    expect(groups.reduce((sum, group) => sum + group.count, 0)).toBe(4)
  })

  it('finds a receipt on a generated charge by its series and date', async () => {
    // #given
    const original = await addMonthly({ description: 'Power' })
    await generateRecurringExpenses(db, '2026-09-10')
    await addReceipt('receipt-power', `${original.id}:2026-09-05`)

    // #when
    const page = await searchExpenses(db, { text: 'Power', has_receipt: true })

    // #then
    expect(page.expenses).toMatchObject([
      { date: '2026-09-05', receipts: ['receipt-power'], recurring: true },
    ])
  })

  it('takes no notice of a removed receipt', async () => {
    // #given
    const expense = await add({ description: 'Dinner' })
    await addReceipt('receipt-dinner', expense.id)
    await changeReceipt(db, userId, 'receipt-dinner', { deleted_at: '2026-10-06T10:00:00.000Z' })

    // #when
    const withReceipt = await found({ text: 'Dinner', has_receipt: true })
    const page = await searchExpenses(db, { text: 'Dinner', has_receipt: false })

    // #then
    expect(withReceipt).toEqual([])
    expect(page.expenses).toMatchObject([{ description: 'Dinner', receipts: [] }])
  })

  it('marks the first charge of a series as recurring', async () => {
    // #given
    await addMonthly({ description: 'Power' })

    // #when
    const page = await searchExpenses(db, { text: 'Power' })

    // #then
    expect(page.expenses[0].recurring).toBe(true)
  })

  it.each<[string, ExpenseFilter]>([
    ['from', { from: '2026-02-30' }],
    ['to', { to: '10/05/2026' }],
    ['min_amount', { min_amount: '1.234' }],
    ['max_amount', { max_amount: 'ten' }],
    ['route', { route: 'other' as Route }],
    ['limit', { limit: 0 }],
    ['limit', { limit: 101 }],
    ['limit', { limit: 1.5 }],
    ['cursor', { cursor: 'nonsense' }],
    ['cursor', { cursor: '2026-10-05|' }],
    ['from', { from: '2026-10-02', to: '2026-10-01' }],
    ['min_amount', { min_amount: '2', max_amount: '1.99' }],
  ])('refuses a bad %s', async (field, filter) => {
    // #when
    const search = searchExpenses(db, filter)

    // #then
    await expect(search).rejects.toThrow(InvalidFilterError)
    await expect(search).rejects.toMatchObject({
      name: 'InvalidFilterError',
      message: expect.stringContaining(field),
    })
  })

  it.each([
    ['min_amount', '1,250'],
    ['max_amount', '1,250.00'],
    ['min_amount', '12,50'],
  ])('refuses a comma in %s: %s', async (field, amount) => {
    // #then
    await expect(searchExpenses(db, { [field]: amount })).rejects.toMatchObject({
      name: 'InvalidFilterError',
      message: `${field} must be an amount in digits without commas, with a point before any decimals and at most two of them, like 12 or 12.50`,
    })
  })
})

async function totals(query: TotalsQuery) {
  return (await getTotals(db, query)).groups
}

describe('getTotals', () => {
  it('keeps currencies apart and orders by month, then currency', async () => {
    // #given
    await add({ date: '2026-11-02', amount: 100 })
    await add({ date: '2026-10-02', amount: 200 })
    await add({ date: '2026-10-03', amount: 300, currency: 'EUR' })

    // #when
    const result = await getTotals(db, { group_by: 'month' })

    // #then
    const month = { id: null, route: null, count: 1 }
    expect(result).toEqual({
      groups: [
        { ...month, key: '2026-10', currency: 'EUR', total: '3.00' },
        { ...month, key: '2026-10', currency: 'USD', total: '2.00' },
        { ...month, key: '2026-11', currency: 'USD', total: '1.00' },
      ],
      overlapping: false,
    })
  })

  it('keeps categories with the same name in two routes apart', async () => {
    // #given
    const personal = await categoryId('personal', 'Meals')
    const business = await categoryId('business', 'Meals')
    await add({ categoryId: personal, amount: 100 })
    await add({ categoryId: business, amount: 200 }, 'business')

    // #when
    const groups = await totals({ group_by: 'category' })

    // #then
    expect(groups).toHaveLength(2)
    expect(groups).toEqual(
      expect.arrayContaining([
        {
          key: 'Meals',
          id: personal,
          route: 'personal',
          currency: 'USD',
          total: '1.00',
          count: 1,
        },
        {
          key: 'Meals',
          id: business,
          route: 'business',
          currency: 'USD',
          total: '2.00',
          count: 1,
        },
      ]),
    )
  })

  it('keeps panels with the same name apart', async () => {
    // #given
    await add({ amount: 100 })
    await add({ amount: 200 }, 'business')

    // #when
    const groups = await totals({ group_by: 'panel' })

    // #then
    expect(groups.map(({ key, route, total }) => [key, route, total]).sort()).toEqual([
      ['Daily', 'business', '2.00'],
      ['Daily', 'personal', '1.00'],
    ])
  })

  it('groups by route within a date range', async () => {
    // #given
    await add({ amount: 100 })
    await add({ amount: 200 }, 'business')
    await add({ amount: 400, date: '2025-01-01' })

    // #when
    const groups = await totals({ group_by: 'route', from: '2026-01-01', to: '2026-12-31' })

    // #then
    const shared = { id: null, currency: 'USD', count: 1 }
    expect(groups).toEqual([
      { ...shared, key: 'business', route: 'business', total: '2.00' },
      { ...shared, key: 'personal', route: 'personal', total: '1.00' },
    ])
  })

  it('limits the totals to one route', async () => {
    // #given
    await add({ amount: 100 })
    await add({ amount: 200 }, 'business')

    // #when
    const groups = await totals({ group_by: 'month', route: 'business' })

    // #then
    expect(groups).toMatchObject([{ total: '2.00', count: 1 }])
  })

  it('counts an expense under each of its tags and says they overlap', async () => {
    // #given
    const expense = await add({ description: 'Hotel +trip +work', amount: 900 })
    await tagExpense(db, userId, expense.id, ['trip'])
    await add({ description: 'Untagged' })

    // #when
    const result = await getTotals(db, { group_by: 'tag' })

    // #then
    const shared = { id: null, route: null, currency: 'USD', total: '9.00', count: 1 }
    expect(result).toEqual({
      groups: [
        { ...shared, key: 'trip' },
        { ...shared, key: 'work' },
      ],
      overlapping: true,
    })
  })

  it('counts an expense once under two tags of the same name', async () => {
    // #given
    const expense = await add({ description: 'Hotel +trip', amount: 900 })
    await db.execute(
      "INSERT INTO tags (id, user_id, name, created_at) VALUES ('tag-twin', ?, 'Trip', '2026')",
      [userId],
    )
    await db.execute("INSERT INTO expense_tags (expense_id, tag_id) VALUES (?, 'tag-twin')", [
      expense.id,
    ])

    // #when
    const groups = await totals({ group_by: 'tag' })

    // #then
    expect(groups).toMatchObject([{ key: 'trip', total: '9.00', count: 1 }])
  })

  it('adds many cents exactly', async () => {
    // #given
    for (let i = 0; i < 300; i++) await add({ amount: 10 })

    // #when
    const groups = await totals({ group_by: 'month' })

    // #then
    expect(groups).toMatchObject([{ total: '30.00', count: 300 }])
  })

  it('adds up to what a search of the same range returns', async () => {
    // #given
    const groceries = await firstCategory('personal', 1)
    for (let i = 0; i < 40; i++) {
      await add(
        {
          description: `Corner Cafe ${i % 3 === 0 ? '+trip +food' : ''}`,
          amount: 1 + i * 37,
          currency: ['USD', 'EUR', 'JPY'][i % 3],
          date: `2026-${String(6 + (i % 6)).padStart(2, '0')}-1${i % 9}`,
        },
        i % 4 === 0 ? 'business' : 'personal',
      )
    }
    const removed = await add({ categoryId: groceries, amount: 99999, date: '2026-09-09' })
    await softDeleteExpense(db, removed.id)
    await addMonthly({ amount: 5000 })
    await generateRecurringExpenses(db, '2026-12-22')
    const range = { from: '2026-07-01', to: '2026-11-30' }

    // #when
    const groups = await totals({ group_by: 'category', ...range })
    const expenses = await everything({ ...range, limit: 7 })

    // #then
    const sum = (rows: { currency: string; amount: string }[]) => {
      const byCurrency: Record<string, number> = {}
      for (const { currency, amount } of rows) {
        byCurrency[currency] = (byCurrency[currency] ?? 0) + parseAmount(amount)!
      }
      return byCurrency
    }
    expect(sum(groups.map((group) => ({ ...group, amount: group.total })))).toEqual(sum(expenses))
    expect(groups.reduce((count, group) => count + group.count, 0)).toBe(expenses.length)
    expect(expenses.length).toBeGreaterThan(30)
  })

  it.each<[string, TotalsQuery]>([
    ['from', { group_by: 'month', from: '2026-13-01' }],
    ['from', { group_by: 'month', from: '2026-10-02', to: '2026-10-01' }],
    ['route', { group_by: 'month', route: 'other' as Route }],
    ['group_by', { group_by: 'toString' as TotalsQuery['group_by'] }],
  ])('refuses a bad %s', async (field, query) => {
    // #when
    const result = getTotals(db, query)

    // #then
    await expect(result).rejects.toThrow(InvalidFilterError)
    await expect(result).rejects.toThrow(field)
  })
})

async function trayIds(query: TrayQuery = {}): Promise<string[]> {
  const ids: string[] = []
  let cursor = query.cursor
  do {
    const page = await listTrayReceipts(db, { ...query, cursor })
    ids.push(...page.receipts.map((receipt) => receipt.id))
    cursor = page.next_cursor ?? undefined
  } while (cursor)
  return ids
}

const UNSCANNED = {
  content_type: 'image/jpeg',
  vendor: null,
  date: null,
  total: null,
  currency: null,
  sales_tax: null,
  description: null,
  category_hint: null,
  unclear: [],
}

describe('receipts', () => {
  it('lists the ones waiting for an expense, newest first', async () => {
    // #given
    const expense = await add()
    await addReceipt('receipt-used', expense.id)
    await addReceipt('receipt-old', null, '2026-10-01T10:00:00.000Z')
    await addReceipt('receipt-new', null, '2026-10-02T10:00:00.000Z')
    await addReceipt('receipt-removed', null)
    await changeReceipt(db, userId, 'receipt-removed', { deleted_at: '2026-10-06T10:00:00.000Z' })
    await changeReceipt(db, userId, 'receipt-new', {
      vendor: 'Corner Cafe',
      receipt_date: '2026-10-02',
      total: 1234,
      currency: 'USD',
      sales_tax: 5,
      description: 'Two coffees',
      category_hint: 'Personal / Meals',
      unclear: JSON.stringify(['total', 'date']),
    })

    // #when
    const page = await listTrayReceipts(db)

    // #then
    expect(page).toEqual({
      receipts: [
        {
          id: 'receipt-new',
          content_type: 'image/jpeg',
          added: '2026-10-02T10:00:00.000Z',
          vendor: 'Corner Cafe',
          date: '2026-10-02',
          total: '12.34',
          currency: 'USD',
          sales_tax: '0.05',
          description: 'Two coffees',
          category_hint: 'Personal / Meals',
          unclear: ['total', 'date'],
        },
        { ...UNSCANNED, id: 'receipt-old', added: '2026-10-01T10:00:00.000Z' },
      ],
      next_cursor: null,
    })
  })

  it('lists the one whose expense another device deleted', async () => {
    // #given
    const expense = await add()
    await addReceipt('receipt-used', (await add()).id)
    await addReceipt('receipt-of-deleted', expense.id)
    await softDeleteExpense(db, expense.id)

    // #when
    const ids = await trayIds({ limit: 1 })

    // #then
    expect(ids).toEqual(['receipt-of-deleted'])
  })

  it.each(['not json', '"total"', '{"total":true}', '[1,"total"]', 'null'])(
    'lists nothing as unclear when the row holds %s',
    async (stored) => {
      // #given
      await addReceipt('receipt-odd', null)
      await changeReceipt(db, userId, 'receipt-odd', { unclear: stored })

      // #when
      const receipt = await getReceiptDetails(db, 'receipt-odd')

      // #then
      expect(receipt?.unclear).toEqual([])
    },
  )

  it('pages through receipts added at one moment without repeating or skipping', async () => {
    // #given
    for (const id of ['receipt-b', 'receipt-c', 'receipt-a']) await addReceipt(id, null)
    await addReceipt('receipt-earlier', null, '2026-10-01T10:00:00.000Z')

    // #when
    const ids = await trayIds({ limit: 1 })

    // #then
    expect(ids).toEqual(['receipt-c', 'receipt-b', 'receipt-a', 'receipt-earlier'])
  })

  it('returns 50 receipts at first and at most 100', async () => {
    // #given
    for (let i = 0; i < 101; i++) await addReceipt(`receipt-${i}`, null)

    // #when
    const usual = await listTrayReceipts(db, { cursor: '' })
    const most = await listTrayReceipts(db, { limit: 100 })

    // #then
    expect(usual.receipts).toHaveLength(50)
    expect(most.receipts).toHaveLength(100)
    expect(most.next_cursor).not.toBeNull()
  })

  it.each<[string, TrayQuery]>([
    ['limit', { limit: 0 }],
    ['limit', { limit: 101 }],
    ['cursor', { cursor: 'nonsense' }],
    ['cursor', { cursor: '2026-10-05T10:00:00.000Z|' }],
  ])('refuses a bad %s', async (field, query) => {
    // #when
    const result = listTrayReceipts(db, query)

    // #then
    await expect(result).rejects.toThrow(InvalidFilterError)
    await expect(result).rejects.toThrow(field)
  })

  it('names the generated charge a receipt is on', async () => {
    // #given
    const original = await addMonthly()
    await generateRecurringExpenses(db, '2026-09-10')
    await addReceipt('receipt-power', `${original.id}:2026-09-05`)
    const [charge] = await db.query<{ id: string }>(
      'SELECT id FROM expenses WHERE source_expense_id = ?',
      [original.id],
    )

    // #when
    const receipt = await getReceiptDetails(db, 'receipt-power')

    // #then
    expect(receipt).toMatchObject({ id: 'receipt-power', expense_id: charge.id })
  })

  it('names no expense when the one a receipt was on is deleted', async () => {
    // #given
    const expense = await add()
    await addReceipt('receipt-left', expense.id)
    await softDeleteExpense(db, expense.id)

    // #when
    const receipt = await getReceiptDetails(db, 'receipt-left')

    // #then
    expect(receipt?.expense_id).toBeNull()
  })

  it('has nothing for a missing or removed receipt', async () => {
    // #given
    await addReceipt('receipt-removed', null)
    await changeReceipt(db, userId, 'receipt-removed', { deleted_at: '2026-10-06T10:00:00.000Z' })

    // #when
    const removed = await getReceiptDetails(db, 'receipt-removed')
    const missing = await getReceiptDetails(db, 'receipt-missing')

    // #then
    expect([removed, missing]).toEqual([null, null])
  })
})

describe('getOverview', () => {
  it('describes a synced copy', async () => {
    // #given
    const d1 = createTestD1().db
    const person = testPerson('a')
    const device = await firstDevice(d1, person)
    const copy = durableDatabase(createTestSqlStore())
    await refreshCopy(copy, person, logReader(d1, person.id))

    // #when
    const overview = await getOverview(copy)

    // #then
    const [{ server_timestamp }] = (
      await d1
        .prepare('SELECT MAX(server_timestamp) AS server_timestamp FROM sync_log WHERE user_id = ?')
        .bind(device.userId)
        .all<{ server_timestamp: string }>()
    ).results
    expect(overview).not.toHaveProperty('base_currency')
    expect(overview).toMatchObject({
      latest_change: server_timestamp,
      tags: [],
      currencies: ['USD'],
      expense_count: 0,
      first_expense_date: null,
      last_expense_date: null,
    })
    expect(overview.routes.map((route) => route.type)).toEqual(['personal', 'business'])
    expect(overview.routes[0].panels).toMatchObject([
      { name: 'Daily', currency: 'USD', is_default: true, archived: false, recurring: null },
      { name: 'Monthly', is_default: false, recurring: 'monthly' },
      { name: 'Annual', recurring: 'annual' },
    ])
  })

  it('summarizes the live expenses', async () => {
    // #given
    await db.execute('CREATE TABLE copy_state (key TEXT PRIMARY KEY, value TEXT)')
    await createCategory(db, await routeId('personal'), 'Zines', '#fff', 99)
    await add({ description: 'Tea +Home', date: '2026-03-01', currency: 'GBP' })
    await add({ description: 'Ink +office +home', date: '2026-07-01' }, 'business')
    const removed = await add({ description: 'Gone +gone', currency: 'CHF', date: '2020-01-01' })
    await softDeleteExpense(db, removed.id)

    // #when
    const overview = await getOverview(db)

    // #then
    expect(overview).toMatchObject({
      latest_change: null,
      tags: ['home', 'office'],
      currencies: ['GBP', 'USD'],
      expense_count: 2,
      first_expense_date: '2026-03-01',
      last_expense_date: '2026-07-01',
    })
    expect(overview.routes[0].categories.at(-1)).toEqual({
      id: expect.any(String),
      name: 'Zines',
    })
  })
})

describe('a copy with nothing synced', () => {
  it.each<[string, (empty: Database) => Promise<unknown>]>([
    ['getOverview', getOverview],
    ['searchExpenses', (empty) => searchExpenses(empty, {})],
    ['getTotals', (empty) => getTotals(empty, { group_by: 'month' })],
    ['listTrayReceipts', (empty) => listTrayReceipts(empty)],
    ['getReceiptDetails', (empty) => getReceiptDetails(empty, 'receipt')],
  ])('makes %s say so', async (_name, read) => {
    // #when
    const result = read(await emptyDatabase())

    // #then
    await expect(result).rejects.toThrow(NothingSyncedError)
    await expect(result).rejects.toMatchObject({
      name: 'NothingSyncedError',
      message: 'Open Pancakemaker on a device, sign in and sync first',
    })
  })
})
