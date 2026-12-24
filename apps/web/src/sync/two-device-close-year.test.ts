import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { tagExpense } from '@pancakemaker/ledger/lenses'
import {
  createExpense,
  createPanel,
  getCategoriesByRoute,
  logSyncEntry,
} from '@pancakemaker/ledger/queries'
import { getTaxExpenses } from '@pancakemaker/ledger/tax-expenses'
import { checkYear, NO_RECEIPT_TAG, NOT_DUPLICATE_TAG, type YearCheck } from '../lib/year-check.js'
import { setUpFakeServer, signedInDevice, sync, USER, type Device } from './test-devices.js'

beforeEach(() => {
  setUpFakeServer()
})

afterEach(() => {
  vi.restoreAllMocks()
})

async function checkOn({ db }: Device): Promise<YearCheck> {
  const convert = (amount: number): number => amount
  const options = { convert, canConvert: () => true, uploading: new Set<string>() }
  return checkYear(await getTaxExpenses(db, USER.id), options)
}

async function spendTwice({ db }: Device): Promise<string[]> {
  const [route] = await db.query<{ id: string }>("SELECT id FROM routes WHERE type = 'business'")
  const panel = await createPanel(db, route.id, 'Trips', 'USD', 9)
  await logSyncEntry(db, USER.id, 'panels', panel.id, 'create', { ...panel })
  const [category] = await getCategoriesByRoute(db, route.id)
  const ids = []
  for (const date of ['2026-03-05', '2026-03-06']) {
    const place = { panelId: panel.id, categoryId: category.id }
    const expense = await createExpense(db, { ...place, amount: 1000, currency: 'USD', date })
    await logSyncEntry(db, USER.id, 'expenses', expense.id, 'create', { ...expense })
    ids.push(expense.id)
  }
  return ids
}

it('counts an answer that another device gave', async () => {
  // #given
  const laptop = await signedInDevice()
  const [earlier, later] = await spendTwice(laptop)
  await sync(laptop)
  const phone = await signedInDevice()
  expect(await checkOn(phone)).toMatchObject({
    withoutReceipt: [{ id: earlier }, { id: later }],
    duplicates: [{ earlier: { id: earlier }, later: { id: later } }],
  })

  // #when
  await tagExpense(laptop.db, USER.id, later, [NO_RECEIPT_TAG, NOT_DUPLICATE_TAG])
  await sync(laptop)
  await sync(phone)

  // #then
  expect(await checkOn(phone)).toMatchObject({ withoutReceipt: [{ id: earlier }], duplicates: [] })
})
