import { beforeEach, describe, expect, it } from 'vitest'
import { getTestDb, setupTestDb } from '../test-utils.js'
import { findReceiptMatches, getExpensesOf, getVendorHistory } from './receipt-matches.js'
import {
  changeReceipt,
  createReceipt,
  getReceipt,
  type ReceiptRow,
} from '@pancakemaker/ledger/receipts'
import { saveNewExpense } from '@pancakemaker/ledger/save-expense'
import { getEditableExpense, removeExpense } from '@pancakemaker/ledger/expense-actions'

const NO_RATES = new Map<string, number>()
let receipt: ReceiptRow

async function addExpense(
  change: { amount?: number; currency?: string; date?: string } = {},
): Promise<string> {
  const { db, state } = getTestDb()
  const [panel] = await db.query<{ id: string }>(
    'SELECT id FROM panels WHERE route_id = ? AND is_default = 1',
    [state.businessRouteId],
  )
  const [category] = await db.query<{ id: string }>(
    'SELECT id FROM categories WHERE route_id = ?',
    [state.businessRouteId],
  )
  const expense = await saveNewExpense(db, state.userId, {
    panelId: panel.id,
    categoryId: category.id,
    amount: 1250,
    currency: 'USD',
    date: '2026-01-05',
    ...change,
  })
  return expense.id
}

async function addReceipt(id: string, expenseKey: string | null): Promise<ReceiptRow> {
  const { db, state } = getTestDb()
  await createReceipt(db, state.userId, {
    id,
    expenseKey,
    contentType: 'image/jpeg',
    byteSize: 1,
  })
  await changeReceipt(db, state.userId, id, {
    vendor: 'Corner Cafe',
    total: 1250,
    currency: 'USD',
    receipt_date: '2026-01-05',
  })
  return (await getReceipt(db, id))!
}

async function matchIds(rates = NO_RATES, waiting: string[] = []): Promise<string[]> {
  const { db, state } = getTestDb()
  const matches = await findReceiptMatches(db, state.userId, receipt, rates, waiting)
  return matches.map((match) => match.id)
}

beforeEach(async () => {
  await setupTestDb()
  receipt = await addReceipt('receipt-1', null)
})

describe('findReceiptMatches', () => {
  it('offers the closest date first, within 5 days', async () => {
    // #given
    const later = await addExpense({ date: '2026-01-08' })
    const sameDay = await addExpense()
    await addExpense({ date: '2026-01-11' })

    // #then
    expect(await matchIds()).toEqual([sameDay, later])
  })

  it('needs the same amount and currency', async () => {
    // #given
    await addExpense({ amount: 1251 })
    await addExpense({ currency: 'CAD' })

    // #then
    expect(await matchIds()).toEqual([])
  })

  it('skips expenses that have a receipt or one waiting to upload', async () => {
    // #given
    await addReceipt('receipt-2', await addExpense())
    const waiting = await addExpense()
    const free = await addExpense()

    // #then
    expect(await matchIds(NO_RATES, [waiting])).toEqual([free])
  })

  it('accepts a foreign charge within 5% of the estimate', async () => {
    // #given
    receipt = { ...receipt, total: 200000, currency: 'JPY' }
    const rates = new Map([['USD', 0.0065]])
    const close = await addExpense({ amount: 1350 })
    await addExpense({ amount: 1400 })

    // #then
    expect(await matchIds(rates)).toEqual([close])
  })

  it('offers nothing when the total is unknown', async () => {
    // #given
    await addExpense()
    receipt = { ...receipt, total: null }

    // #then
    expect(await matchIds()).toEqual([])
  })
})

it('remembers the category each vendor went to', async () => {
  // #given
  const { db } = getTestDb()
  await addReceipt('receipt-2', await addExpense())

  // #when
  const history = await getVendorHistory(db)

  // #then
  expect(history).toEqual([
    { description: 'Corner Cafe', category_id: expect.any(String) as string },
  ])
})

describe('getExpensesOf', () => {
  it('finds the expense of each receipt that has one', async () => {
    // #given
    const { db, state } = getTestDb()
    const expense = await addExpense()
    await addReceipt('receipt-2', expense)

    // #then
    expect(await getExpensesOf(db, state.userId, ['receipt-1', 'receipt-2', 'unknown'])).toEqual(
      new Map([['receipt-2', expense]]),
    )
    expect(await getExpensesOf(db, state.userId, [])).toEqual(new Map())
  })

  it('leaves out a removed expense', async () => {
    // #given
    const { db, state } = getTestDb()
    const expense = await addExpense()
    await addReceipt('receipt-2', expense)
    await removeExpense(db, state.userId, (await getEditableExpense(db, state.userId, expense))!)

    // #then
    expect(await getExpensesOf(db, state.userId, ['receipt-2'])).toEqual(new Map())
  })
})
