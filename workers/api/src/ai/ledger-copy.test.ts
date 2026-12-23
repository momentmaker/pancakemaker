import { describe, it, expect, beforeEach, vi } from 'vitest'
import {
  duplicateExpense,
  editExpense,
  getEditableExpense,
  removeExpense,
  removeRecurringSeries,
  type EditableExpense,
} from '@pancakemaker/ledger/expense-actions'
import { expenseOccurrenceKey } from '@pancakemaker/ledger/expense-key'
import { saveExpenseReview } from '@pancakemaker/ledger/expense-reviews'
import { deleteGroup } from '@pancakemaker/ledger/group-deletes'
import type { Database } from '@pancakemaker/ledger/interface'
import { tagExpense, untagExpense } from '@pancakemaker/ledger/lenses'
import { changePanel } from '@pancakemaker/ledger/panel-changes'
import {
  createCategory,
  createPanel,
  logSyncEntry,
  updateUserBaseCurrency,
} from '@pancakemaker/ledger/queries'
import { changeReceipt, createReceipt } from '@pancakemaker/ledger/receipts'
import { generateRecurringExpenses } from '@pancakemaker/ledger/recurring-generator'
import { saveNewExpense } from '@pancakemaker/ledger/save-expense'
import type { SyncPullEntry } from '@pancakemaker/ledger/sync-entry'
import { createTestD1 } from '../test-d1.js'
import { durableDatabase } from './durable-database.js'
import { HistoryTooLongError } from './errors.js'
import {
  CopyOutOfDateError,
  logReader,
  MAX_NEW_CHARS,
  MAX_NEW_ENTRIES,
  refreshCopy,
  WrongPersonError,
  type Person,
  type ReadLogPage,
} from './ledger-copy.js'
import {
  anotherDevice,
  applyingEveryEntry,
  firstDevice,
  ledgerRows,
  localDevice,
  nextMoment,
  readWholeLog,
  signInFirstDevice,
  syncDevice,
  testPerson,
  type TestDevice,
} from './test-device.js'
import { createTestSqlStore } from './test-sql-store.js'

const PERSON = testPerson('a')
const TODAY = '2026-12-22'

let d1: D1Database
let copy: Database

beforeEach(() => {
  d1 = createTestD1().db
  copy = emptyCopy()
})

function emptyCopy(): Database {
  return durableDatabase(createTestSqlStore())
}

function refresh(
  db: Database,
  person: Person = PERSON,
  expectedFailures: string[] = [],
): Promise<void> {
  return applyingEveryEntry(
    () => refreshCopy(db, person, logReader(d1, person.id)),
    expectedFailures,
  )
}

// Like AiLedger, this empties an out-of-date copy and refreshes again.
async function refreshOrRebuild(expectedFailures: string[]): Promise<'refreshed' | 'rebuilt'> {
  try {
    await refresh(copy, PERSON, expectedFailures)
    return 'refreshed'
  } catch (error) {
    if (!(error instanceof CopyOutOfDateError)) throw error
    copy = emptyCopy()
    await refresh(copy, PERSON, expectedFailures)
    return 'rebuilt'
  }
}

async function sync(device: TestDevice): Promise<void> {
  await syncDevice(d1, device)
  await refresh(copy)
  await nextMoment()
}

// The copy followed the log step by step. A second one gets the whole log at once.
async function expectSameRowsEverywhere(
  devices: TestDevice[],
  expectedFailures: string[] = [],
): Promise<void> {
  const rebuilt = emptyCopy()
  await refresh(copy, PERSON, expectedFailures)
  await refresh(rebuilt, PERSON, expectedFailures)
  const log = await readWholeLog(d1, PERSON)
  const [expected, ...others] = await Promise.all(devices.map(({ db }) => ledgerRows(db, log)))
  for (const rows of others) expect(rows).toEqual(expected)
  expect(await ledgerRows(copy, log)).toEqual(expected)
  expect(await ledgerRows(rebuilt, log)).toEqual(expected)
  expect(await count(copy, 'sync_log')).toBe(0)
  expect(await count(rebuilt, 'sync_log')).toBe(0)
}

interface Place {
  routeId: string
  panelId: string
  categoryId: string
}

async function place(device: TestDevice, recurrence: string | null = null): Promise<Place> {
  const [found] = await device.db.query<Place>(
    `SELECT p.route_id AS routeId, p.id AS panelId, c.id AS categoryId
     FROM panels p JOIN routes r ON r.id = p.route_id JOIN categories c ON c.route_id = r.id
     WHERE r.type = 'personal' AND p.recurrence_type IS ? ORDER BY c.sort_order LIMIT 1`,
    [recurrence],
  )
  return found
}

async function addExpense(
  device: TestDevice,
  where: Pick<Place, 'panelId' | 'categoryId'>,
  description: string,
): Promise<string> {
  const { id } = await saveNewExpense(device.db, device.userId, {
    panelId: where.panelId,
    categoryId: where.categoryId,
    amount: 1250,
    currency: 'USD',
    date: '2026-10-05',
    description,
  })
  return id
}

async function addCategory(device: TestDevice, routeId: string, name: string): Promise<string> {
  const category = await createCategory(device.db, routeId, name, '#fff', 50)
  await logSyncEntry(device.db, device.userId, 'categories', category.id, 'create', { ...category })
  return category.id
}

async function addPanel(device: TestDevice, routeId: string, name: string): Promise<string> {
  const panel = await createPanel(device.db, routeId, name, 'USD', 50)
  await logSyncEntry(device.db, device.userId, 'panels', panel.id, 'create', { ...panel })
  return panel.id
}

async function editable(device: TestDevice, id: string): Promise<EditableExpense> {
  return (await getEditableExpense(device.db, device.userId, id))!
}

async function changeAmount(device: TestDevice, id: string, amount: number) {
  const expense = await editable(device, id)
  return editExpense(device.db, device.userId, expense, {
    amount,
    description: expense.description ?? '',
    date: expense.date,
    panelId: expense.panel_id,
    categoryId: expense.category_id,
  })
}

async function occurrence(device: TestDevice, date: string): Promise<EditableExpense> {
  const [{ id }] = await device.db.query<{ id: string }>(
    'SELECT id FROM expenses WHERE date = ? AND source_expense_id IS NOT NULL',
    [date],
  )
  return editable(device, id)
}

async function count(db: Database, where: string): Promise<number> {
  const [{ n }] = await db.query<{ n: number }>(`SELECT COUNT(*) AS n FROM ${where}`)
  return n
}

async function liveExpenses(db: Database): Promise<unknown[]> {
  return db.query(
    `SELECT id, amount, currency, date, panel_id, category_id FROM expenses
     WHERE deleted_at IS NULL ORDER BY date, id`,
  )
}

async function deviceWithSeries(): Promise<TestDevice> {
  const device = await firstDevice(d1, PERSON)
  const monthly = await place(device, 'monthly')
  await saveNewExpense(device.db, device.userId, {
    ...monthly,
    amount: 5000,
    currency: 'USD',
    date: '2026-08-05',
    description: 'Power',
    isRecurring: true,
    recurrenceType: 'monthly',
    recurrenceDay: 5,
  })
  await nextMoment()
  await generateRecurringExpenses(device.db, TODAY)
  await sync(device)
  return device
}

describe('a copy and a device', () => {
  it('have the same starting data', async () => {
    // #given
    await refresh(copy)

    // #when
    const device = await firstDevice(d1, PERSON)

    // #then
    await expectSameRowsEverywhere([device])
    expect(await count(copy, 'panels')).toBe(6)
  })

  it('have the same base currency after it was changed before the first sign-in', async () => {
    // #given
    await refresh(copy)
    const device = await localDevice()
    await updateUserBaseCurrency(device.db, device.userId, 'JPY')

    // #when
    await signInFirstDevice(d1, device, PERSON)

    // #then
    await expectSameRowsEverywhere([device])
    expect(await copy.query('SELECT base_currency FROM users')).toEqual([{ base_currency: 'JPY' }])
  })

  it('have one default panel after it was changed before the first sign-in', async () => {
    // #given
    const device = await localDevice()
    const start = await place(device)
    const travel = await addPanel(device, start.routeId, 'Travel')
    await changePanel(device.db, device.userId, travel, { is_default: 1 })
    await changePanel(device.db, device.userId, start.panelId, { is_default: 1 })

    // #when
    await signInFirstDevice(d1, device, PERSON)

    // #then
    await expectSameRowsEverywhere([device])
    expect(
      await copy.query('SELECT id FROM panels WHERE is_default = 1 AND route_id = ?', [
        start.routeId,
      ]),
    ).toEqual([{ id: start.panelId }])
  })

  it('have the same new, edited, moved and reviewed expenses', async () => {
    // #given
    const device = await firstDevice(d1, PERSON)
    const start = await place(device)
    const travel = await addPanel(device, start.routeId, 'Travel')
    const [edited, moved, reviewed] = [
      await addExpense(device, start, 'Corner Cafe'),
      await addExpense(device, start, 'Train'),
      await addExpense(device, start, 'Desk lamp'),
    ]
    await sync(device)

    // #when
    await changeAmount(device, edited, 1800)
    await editExpense(device.db, device.userId, await editable(device, moved), {
      amount: 990,
      description: 'Night train',
      date: '2026-10-06',
      panelId: travel,
      categoryId: start.categoryId,
    })
    await saveExpenseReview(device.db, device.userId, await editable(device, reviewed), {
      buy_again: 'yes',
      planned_uses: 10,
    })
    await sync(device)
    await saveExpenseReview(device.db, device.userId, await editable(device, reviewed), 'increment')
    const { undo } = await changeAmount(device, edited, 2400)
    await sync(device)
    await undo()
    await duplicateExpense(device.db, device.userId, await editable(device, edited), travel)
    await sync(device)

    // #then
    await expectSameRowsEverywhere([device])
    expect(await count(copy, "expenses WHERE description = 'Corner Cafe' AND amount = 1800")).toBe(
      2,
    )
  })

  it('have the same deleted and restored expenses', async () => {
    // #given
    const device = await firstDevice(d1, PERSON)
    const start = await place(device)
    const deleted = await addExpense(device, start, 'Corner Cafe')
    const restored = await addExpense(device, start, 'Train')
    const restoredAtOnce = await addExpense(device, start, 'Desk lamp')
    await sync(device)

    // #when
    await removeExpense(device.db, device.userId, await editable(device, deleted))
    const { undo } = await removeExpense(device.db, device.userId, await editable(device, restored))
    await sync(device)
    await undo()
    const again = await removeExpense(
      device.db,
      device.userId,
      await editable(device, restoredAtOnce),
    )
    await nextMoment()
    await again.undo()
    await sync(device)

    // #then
    await expectSameRowsEverywhere([device])
    expect(await count(copy, 'expenses WHERE deleted_at IS NULL')).toBe(2)
  })

  it('agree about an expense changed on two devices', async () => {
    // #given
    const laptop = await firstDevice(d1, PERSON)
    const id = await addExpense(laptop, await place(laptop), 'Corner Cafe')
    await sync(laptop)
    const phone = await anotherDevice(d1, PERSON)

    // #when
    await changeAmount(laptop, id, 1800)
    await nextMoment()
    await changeAmount(phone, id, 2100)
    await sync(phone)
    await sync(laptop)
    await sync(phone)
    await removeExpense(phone.db, phone.userId, await editable(phone, id))
    await sync(phone)
    await sync(laptop)

    // #then
    await expectSameRowsEverywhere([laptop, phone])
  })

  it('have the same rows after a category is deleted with its expenses', async () => {
    // #given
    const device = await firstDevice(d1, PERSON)
    const start = await place(device)
    const categoryId = await addCategory(device, start.routeId, 'Cafes')
    await addExpense(device, { ...start, categoryId }, 'Corner Cafe')
    const deleted = await addExpense(device, { ...start, categoryId }, 'Tea')
    await addExpense(device, start, 'Train')
    await sync(device)
    await removeExpense(device.db, device.userId, await editable(device, deleted))
    await sync(device)

    // #when
    await deleteGroup(device.db, device.userId, 'categories', categoryId)
    await sync(device)

    // #then
    await expectSameRowsEverywhere([device])
    expect(await count(copy, 'expenses')).toBe(1)
  })

  it('have the same rows after a category is deleted with a tagged expense', async () => {
    // #given
    const device = await firstDevice(d1, PERSON)
    const start = await place(device)
    const categoryId = await addCategory(device, start.routeId, 'Cafes')
    await addExpense(device, { ...start, categoryId }, 'Corner Cafe +trip')
    await sync(device)

    // #when
    await deleteGroup(device.db, device.userId, 'categories', categoryId)
    await sync(device)

    // #then: in one go, the expense is gone before its tag is added.
    await expectSameRowsEverywhere([device], ['expense_tags create'])
    expect(await count(copy, 'expense_tags')).toBe(0)
  })

  it('have the same rows after a category is deleted and its expenses moved', async () => {
    // #given
    const device = await firstDevice(d1, PERSON)
    const start = await place(device)
    const categoryId = await addCategory(device, start.routeId, 'Cafes')
    const moved = await addExpense(device, { ...start, categoryId }, 'Corner Cafe +trip')
    await sync(device)

    // #when
    await deleteGroup(device.db, device.userId, 'categories', categoryId, start.categoryId)
    await sync(device)
    await changeAmount(device, moved, 1800)
    await sync(device)

    // #then
    await expectSameRowsEverywhere([device])
    expect(await count(copy, `expenses WHERE category_id = '${start.categoryId}'`)).toBe(1)
  })

  it('have the same rows after a panel is deleted and its expenses kept', async () => {
    // #given
    const device = await firstDevice(d1, PERSON)
    const start = await place(device)
    const panelId = await addPanel(device, start.routeId, 'Travel')
    await addExpense(device, { ...start, panelId }, 'Train')
    await sync(device)

    // #when
    await deleteGroup(device.db, device.userId, 'panels', panelId, start.panelId)
    await sync(device)

    // #then
    await expectSameRowsEverywhere([device])
    expect(await count(copy, `expenses WHERE panel_id = '${start.panelId}'`)).toBe(1)
  })

  it('have the same rows when another device adds to a category as it is deleted', async () => {
    // #given
    const laptop = await firstDevice(d1, PERSON)
    const start = await place(laptop)
    const categoryId = await addCategory(laptop, start.routeId, 'Cafes')
    await addExpense(laptop, { ...start, categoryId }, 'Corner Cafe')
    await sync(laptop)
    const phone = await anotherDevice(d1, PERSON)

    // #when
    await deleteGroup(laptop.db, laptop.userId, 'categories', categoryId, start.categoryId)
    await addExpense(phone, { ...start, categoryId }, 'Tea')
    await sync(laptop)
    await sync(phone)
    await sync(laptop)

    // #then
    await expectSameRowsEverywhere([laptop, phone])
  })

  it('have the same recurring charges', async () => {
    // #given
    const device = await deviceWithSeries()

    // #when
    await changeAmount(device, (await occurrence(device, '2026-09-05')).id, 7300)
    await sync(device)
    await removeExpense(device.db, device.userId, await occurrence(device, '2026-10-05'))
    await sync(device)
    await removeRecurringSeries(device.db, device.userId, await occurrence(device, '2026-12-05'))
    await sync(device)
    await generateRecurringExpenses(device.db, '2027-02-22')
    await sync(device)

    // #then
    await expectSameRowsEverywhere([device])
    const live = await copy.query<{ date: string; amount: number }>(
      'SELECT date, amount FROM expenses WHERE deleted_at IS NULL ORDER BY date',
    )
    expect(live.map((row) => `${row.date} ${row.amount}`)).toEqual([
      '2026-08-05 5000',
      '2026-09-05 7300',
      '2026-11-05 5000',
    ])
  })

  it('have the same charges of a series that was stopped and started again', async () => {
    // #given
    const device = await deviceWithSeries()
    const from = await occurrence(device, '2026-11-05')
    const { undo } = await removeRecurringSeries(device.db, device.userId, from)
    await sync(device)

    // #when
    await undo()
    await generateRecurringExpenses(device.db, '2027-01-22')
    await sync(device)

    // #then
    await expectSameRowsEverywhere([device])
    expect(await count(copy, 'expenses WHERE deleted_at IS NULL')).toBe(6)
  })

  it('have the same charges when two devices generate the same month', async () => {
    // #given
    const laptop = await deviceWithSeries()
    const phone = await anotherDevice(d1, PERSON)
    await changeAmount(laptop, (await occurrence(laptop, '2026-12-05')).id, 7300)

    // #when
    await generateRecurringExpenses(phone.db, '2027-01-22')
    await nextMoment()
    await generateRecurringExpenses(laptop.db, '2027-01-22')
    for (const device of [laptop, phone, laptop]) await sync(device)

    // #then
    await expectSameRowsEverywhere([laptop, phone])
  })

  it('have the same charges when a series is stopped before a later charge arrives', async () => {
    // #given
    const laptop = await deviceWithSeries()
    const phone = await anotherDevice(d1, PERSON)
    await generateRecurringExpenses(phone.db, '2027-01-22')
    await sync(phone)

    // #when
    await removeRecurringSeries(laptop.db, laptop.userId, await occurrence(laptop, '2026-12-05'))
    for (const device of [laptop, phone, laptop]) {
      await sync(device)
      await generateRecurringExpenses(device.db, '2027-01-22')
    }

    // #then: the laptop never took on the January charge, so it has no deleted row for it.
    await expectSameRowsEverywhere([phone])
    expect(await liveExpenses(copy)).toEqual(await liveExpenses(laptop.db))
    expect(await count(copy, "expenses WHERE date > '2026-12-01' AND deleted_at IS NULL")).toBe(0)
  })

  it('have the same charges when one past the end arrives after the series was stopped', async () => {
    // #given
    const laptop = await deviceWithSeries()
    const phone = await anotherDevice(d1, PERSON)
    await generateRecurringExpenses(phone.db, '2027-01-22')
    await sync(phone)
    await generateRecurringExpenses(phone.db, '2027-02-22')
    await nextMoment()
    await changeAmount(phone, (await occurrence(phone, '2027-01-05')).id, 7300)
    await removeRecurringSeries(laptop.db, laptop.userId, await occurrence(laptop, '2026-12-05'))
    await sync(laptop)

    // #when
    for (const device of [phone, laptop]) {
      await sync(device)
      await generateRecurringExpenses(device.db, '2027-02-22')
    }

    // #then: only the phone has a deleted row for February, which reached the log after the stop.
    const rebuilt = emptyCopy()
    await refresh(rebuilt)
    const expected = await liveExpenses(laptop.db)
    expect(expected).toHaveLength(4)
    for (const db of [phone.db, copy, rebuilt]) expect(await liveExpenses(db)).toEqual(expected)
  })

  it('have the same charges after the first charge of a stopped series is deleted', async () => {
    // #given
    const laptop = await deviceWithSeries()
    const phone = await anotherDevice(d1, PERSON)
    await changeAmount(phone, (await occurrence(phone, '2026-12-05')).id, 7300)
    await removeRecurringSeries(laptop.db, laptop.userId, await occurrence(laptop, '2026-12-05'))
    for (const device of [laptop, phone, laptop]) {
      await sync(device)
      await generateRecurringExpenses(device.db, TODAY)
    }

    // #when
    const [{ id: first }] = await laptop.db.query<{ id: string }>(
      'SELECT id FROM expenses WHERE source_expense_id IS NULL',
    )
    await removeExpense(laptop.db, laptop.userId, await editable(laptop, first))
    await sync(laptop)
    await sync(phone)

    // #then
    await expectSameRowsEverywhere([laptop, phone])
    expect(await copy.query('SELECT date FROM expenses WHERE deleted_at IS NULL')).toHaveLength(3)
    expect(await count(copy, "expenses WHERE date = '2026-12-05' AND deleted_at IS NULL")).toBe(0)
  })

  it('have the same receipt after its charge is removed past the end of a series', async () => {
    // #given
    const laptop = await deviceWithSeries()
    const phone = await anotherDevice(d1, PERSON)
    await generateRecurringExpenses(phone.db, '2027-01-22')
    await createReceipt(phone.db, phone.userId, {
      id: 'receipt-january',
      expenseKey: expenseOccurrenceKey(await occurrence(phone, '2027-01-05')),
      contentType: 'image/jpeg',
      byteSize: 1000,
    })
    await sync(phone)

    // #when
    await removeRecurringSeries(laptop.db, laptop.userId, await occurrence(laptop, '2026-12-05'))
    await sync(laptop)
    expect(await copy.query('SELECT expense_key FROM receipts')).not.toEqual([
      { expense_key: null },
    ])
    for (const device of [phone, laptop, phone]) {
      await sync(device)
      await generateRecurringExpenses(device.db, '2027-01-22')
      await sync(device)
    }

    // #then
    await expectSameRowsEverywhere([phone])
    expect(await copy.query('SELECT expense_key FROM receipts')).toEqual([{ expense_key: null }])
  })

  it('have the same tags, including one name made on two devices', async () => {
    // #given
    const laptop = await firstDevice(d1, PERSON)
    const start = await place(laptop)
    const cafe = await addExpense(laptop, start, 'Corner Cafe')
    const train = await addExpense(laptop, start, 'Train')
    await sync(laptop)
    const phone = await anotherDevice(d1, PERSON)

    // #when
    await tagExpense(laptop.db, laptop.userId, cafe, ['trip', 'work'])
    await tagExpense(phone.db, phone.userId, cafe, ['trip'])
    await tagExpense(phone.db, phone.userId, train, ['trip'])
    for (const device of [laptop, phone, laptop]) await sync(device)
    expect(await count(copy, "tags WHERE name = 'trip'")).toBe(2)
    await untagExpense(laptop.db, laptop.userId, cafe, 'trip')
    for (const device of [laptop, phone]) await sync(device)

    // #then
    await expectSameRowsEverywhere([laptop, phone])
    expect(await count(copy, 'expense_tags')).toBe(2)
  })

  it('have the same receipts', async () => {
    // #given
    const device = await firstDevice(d1, PERSON)
    const start = await place(device)
    const cafe = await editable(device, await addExpense(device, start, 'Corner Cafe'))
    const train = await editable(device, await addExpense(device, start, 'Train'))
    const add = (id: string, expenseKey: string | null) =>
      createReceipt(device.db, device.userId, {
        id,
        expenseKey,
        contentType: 'image/jpeg',
        byteSize: 1000,
      })
    await add('receipt-moved', expenseOccurrenceKey(cafe))
    await add('receipt-removed', null)
    await add('receipt-with-expense', null)
    await sync(device)

    // #when
    await changeReceipt(device.db, device.userId, 'receipt-moved', {
      expense_key: expenseOccurrenceKey(train),
      vendor: 'Corner Cafe',
      total: 1250,
    })
    await changeReceipt(device.db, device.userId, 'receipt-with-expense', {
      expense_key: expenseOccurrenceKey(cafe),
    })
    await sync(device)
    await changeReceipt(device.db, device.userId, 'receipt-removed', {
      deleted_at: new Date().toISOString(),
    })
    const { undo } = await removeExpense(device.db, device.userId, train)
    await removeExpense(device.db, device.userId, cafe)
    await sync(device)
    await undo()
    await sync(device)

    // #then
    await expectSameRowsEverywhere([device])
    const live = await copy.query('SELECT id, expense_key FROM receipts WHERE deleted_at IS NULL')
    expect(live).toEqual([{ id: 'receipt-moved', expense_key: expenseOccurrenceKey(train) }])
  })
})

describe('a log longer than one page', () => {
  async function addManyExpenses(device: TestDevice, where: Place): Promise<void> {
    for (let i = 0; i <= 1000; i++) await addExpense(device, where, `Coffee ${i}`)
  }

  it('gives the same rows when expenses were logged before their category and panel', async () => {
    // #given
    await refresh(copy)
    const device = await localDevice()
    await addManyExpenses(device, await place(device))

    // #when
    await signInFirstDevice(d1, device, PERSON)
    await refresh(copy)

    // #then
    const { entries: firstPage } = await logReader(d1, PERSON.id)(null)
    expect(firstPage.every((entry) => entry.table_name === 'expenses')).toBe(true)
    await expectSameRowsEverywhere([device])
    expect(await count(copy, 'expenses')).toBe(1001)
  })

  it('changes nothing when a page cannot be read, and catches up the next time', async () => {
    // #given
    const device = await firstDevice(d1, PERSON)
    await refresh(copy)
    const before = await copy.query('SELECT * FROM copy_state ORDER BY key')
    await addManyExpenses(device, await place(device))
    await syncDevice(d1, device)
    const readPage = logReader(d1, PERSON.id)
    let reads = 0
    const failingOnTheSecondPage: ReadLogPage = (cursor) => {
      reads++
      return reads === 2 ? Promise.reject(new Error('D1 is unavailable')) : readPage(cursor)
    }

    // #when
    await expect(refreshCopy(copy, PERSON, failingOnTheSecondPage)).rejects.toThrow(
      'D1 is unavailable',
    )

    // #then
    expect(await count(copy, 'expenses')).toBe(0)
    expect(await copy.query('SELECT * FROM copy_state ORDER BY key')).toEqual(before)
    await expectSameRowsEverywhere([device])
  })
})

describe('a log that is too long', () => {
  const PAGE_SIZE = 1000
  const LARGE_ENTRIES = 12

  type Size = [name: string, entries: number, chars: number]

  const AT_LIMIT: Size[] = [
    ['entries', MAX_NEW_ENTRIES, 0],
    ['characters', LARGE_ENTRIES, MAX_NEW_CHARS],
  ]
  const OVER_LIMIT: Size[] = [
    ['entries', MAX_NEW_ENTRIES + 1, 0],
    ['characters', LARGE_ENTRIES, MAX_NEW_CHARS + 1],
  ]

  function tagEntry(position: number, length: number): SyncPullEntry {
    const id = `tag-${String(position).padStart(6, '0')}`
    const tag = { id, user_id: PERSON.id, name: id, created_at: '2026-01-01T00:00:00.000Z' }
    const missing = Math.max(0, length - JSON.stringify(tag).length)
    return {
      id,
      table_name: 'tags',
      record_id: id,
      action: 'create',
      payload: JSON.stringify({ ...tag, name: id + 'x'.repeat(missing) }),
      local_timestamp: tag.created_at,
      server_timestamp: tag.created_at,
    }
  }

  // `chars` is the length of all payloads together, or 0 for short ones.
  function tagLog(entries: number, chars: number, start = 0): SyncPullEntry[] {
    const each = Math.floor(chars / entries)
    return Array.from({ length: entries }, (_, index) =>
      tagEntry(start + index, index === 0 ? chars - each * (entries - 1) : each),
    )
  }

  function pagesOf(log: SyncPullEntry[], pageSize = PAGE_SIZE) {
    return vi.fn<ReadLogPage>(async (cursor) => {
      const start = log.findIndex((entry) => `${entry.server_timestamp}|${entry.id}` === cursor) + 1
      const entries = log.slice(start, start + pageSize)
      return { entries, hasMore: start + pageSize < log.length }
    })
  }

  const copyState = (): Promise<unknown[]> => copy.query('SELECT * FROM copy_state ORDER BY key')

  it.each(OVER_LIMIT)(
    'is refused over the limit of %s, and the copy stays as it was',
    async (_name, entries, chars) => {
      // #given
      const applied = tagLog(1, 0)
      await refreshCopy(copy, PERSON, pagesOf(applied))
      const before = await copyState()

      // #when
      const log = [...applied, ...tagLog(entries, chars, 1)]
      const refreshed = refreshCopy(copy, PERSON, pagesOf(log))

      // #then
      await expect(refreshed).rejects.toBeInstanceOf(HistoryTooLongError)
      expect(await count(copy, 'tags')).toBe(1)
      expect(await copyState()).toEqual(before)
    },
  )

  it.each(OVER_LIMIT)(
    'is refused over the limit of %s when the copy is made',
    async (_name, entries, chars) => {
      // #when
      const refreshed = refreshCopy(copy, PERSON, pagesOf(tagLog(entries, chars)))

      // #then
      await expect(refreshed).rejects.toBeInstanceOf(HistoryTooLongError)
      expect(await count(copy, 'tags')).toBe(0)
      expect(await count(copy, "copy_state WHERE key = 'cursor'")).toBe(0)
    },
  )

  it('is read no further than the page that passes the limit of entries', async () => {
    // #given
    const readPage = pagesOf(tagLog(MAX_NEW_ENTRIES + 3 * PAGE_SIZE, 0))

    // #when
    await expect(refreshCopy(copy, PERSON, readPage)).rejects.toThrow(HistoryTooLongError)

    // #then
    expect(readPage).toHaveBeenCalledTimes(MAX_NEW_ENTRIES / PAGE_SIZE + 1)
  })

  it('is read no further than the page that passes the limit of characters', async () => {
    // #given
    const readPage = pagesOf(tagLog(2 * LARGE_ENTRIES, 2 * MAX_NEW_CHARS), 1)

    // #when
    await expect(refreshCopy(copy, PERSON, readPage)).rejects.toThrow(HistoryTooLongError)

    // #then
    expect(readPage).toHaveBeenCalledTimes(LARGE_ENTRIES + 1)
  })

  it.each(AT_LIMIT)(
    'is read at the limit of %s, and the copy still takes what comes later',
    { timeout: 30_000 },
    async (_name, entries, chars) => {
      // #given
      const log = tagLog(entries, chars)
      await refreshCopy(copy, PERSON, pagesOf(log))
      const atLimit = await count(copy, 'tags')

      // #when
      await refreshCopy(copy, PERSON, pagesOf([...log, ...tagLog(2, 0, entries)]))

      // #then
      expect([atLimit, await count(copy, 'tags')]).toEqual([entries, entries + 2])
    },
  )
})

describe('a copy with entries that failed to apply', () => {
  const TAG_FAILURE = ['expense_tags create']

  const hasFailedEntries = async (): Promise<boolean> =>
    (await copy.query("SELECT 1 FROM copy_state WHERE key = 'has_failed_entries'")).length > 0

  async function taggedExpense(device: TestDevice): Promise<{ id: string; categoryId: string }> {
    const start = await place(device)
    const categoryId = await addCategory(device, start.routeId, 'Cafes')
    const id = await addExpense(device, { ...start, categoryId }, 'Corner Cafe +trip')
    await syncDevice(d1, device)
    return { id, categoryId }
  }

  // Read in one go, the expense is gone before its tag is added.
  async function deviceWithDeletedTag(): Promise<TestDevice> {
    const device = await firstDevice(d1, PERSON)
    const { categoryId } = await taggedExpense(device)
    await deleteGroup(device.db, device.userId, 'categories', categoryId)
    await syncDevice(d1, device)
    return device
  }

  // A device that was offline adds a tag after the expense went for good.
  async function deviceWithHarmlessFailure(): Promise<TestDevice> {
    const device = await firstDevice(d1, PERSON)
    const { id, categoryId } = await taggedExpense(device)
    const offline = await anotherDevice(d1, PERSON)
    await tagExpense(offline.db, offline.userId, id, ['late'])
    await deleteGroup(device.db, device.userId, 'categories', categoryId)
    await syncDevice(d1, device)
    await syncDevice(d1, offline, TAG_FAILURE)
    await syncDevice(d1, device, TAG_FAILURE)
    return device
  }

  it('isn’t rebuilt for the tag of an expense that went for good later', async () => {
    // #given
    const device = await deviceWithDeletedTag()
    await refresh(copy, PERSON, TAG_FAILURE)
    const isFlagged = await hasFailedEntries()
    await addExpense(device, await place(device), 'Train')
    await syncDevice(d1, device)

    // #when
    const outcome = await refreshOrRebuild([])

    // #then
    expect([isFlagged, outcome]).toEqual([false, 'refreshed'])
    await expectSameRowsEverywhere([device], TAG_FAILURE)
  })

  it('isn’t rebuilt when the expense was added again later', async () => {
    // #given
    const device = await firstDevice(d1, PERSON)
    const start = await place(device)
    const { id, categoryId } = await taggedExpense(device)
    await deleteGroup(device.db, device.userId, 'categories', categoryId)
    await saveNewExpense(device.db, device.userId, {
      ...start,
      id,
      amount: 450,
      currency: 'USD',
      date: '2026-10-05',
      description: 'Corner Cafe +again',
    })
    await syncDevice(d1, device)

    // #when
    await refresh(copy, PERSON, TAG_FAILURE)

    // #then
    expect(await hasFailedEntries()).toBe(false)
    await expectSameRowsEverywhere([device], TAG_FAILURE)
  })

  it('is flagged for a late tag from a device that was offline', async () => {
    // #given
    await deviceWithHarmlessFailure()

    // #when
    await refresh(copy, PERSON, TAG_FAILURE)

    // #then
    expect(await hasFailedEntries()).toBe(true)
  })

  it('is flagged for a tag that fails for another reason', async () => {
    // #given
    const device = await deviceWithDeletedTag()
    const id = await addExpense(device, await place(device), 'Train')
    await logSyncEntry(device.db, device.userId, 'expense_tags', `${id}:unknown`, 'create', {
      expense_id: id,
      tag_id: 'unknown',
    })
    await syncDevice(d1, device, TAG_FAILURE)

    // #when
    await refresh(copy, PERSON, TAG_FAILURE)

    // #then
    expect(await hasFailedEntries()).toBe(true)
  })

  it('is flagged for a tag that fails before its expense is deleted but not for good', async () => {
    // #given
    const device = await firstDevice(d1, PERSON)
    const id = await addExpense(device, await place(device), 'Train')
    await logSyncEntry(device.db, device.userId, 'expense_tags', `${id}:unknown`, 'create', {
      expense_id: id,
      tag_id: 'unknown',
    })
    await removeExpense(device.db, device.userId, await editable(device, id))
    await syncDevice(d1, device, TAG_FAILURE)

    // #when
    await refresh(copy, PERSON, TAG_FAILURE)

    // #then
    expect(await hasFailedEntries()).toBe(true)
  })

  it('is flagged for an expense that fails before it goes for good', async () => {
    // #given
    const device = await firstDevice(d1, PERSON)
    const { id, categoryId } = await taggedExpense(device)
    await deleteGroup(device.db, device.userId, 'categories', categoryId)
    await syncDevice(d1, device)
    await d1
      .prepare(
        `UPDATE sync_log SET payload = json_set(payload, '$.category_id', 'unknown')
         WHERE table_name = 'expenses' AND action = 'create' AND record_id = ?`,
      )
      .bind(id)
      .run()

    // #when
    await refresh(copy, PERSON, ['expenses create', ...TAG_FAILURE])

    // #then
    expect(await hasFailedEntries()).toBe(true)
  })

  it('is flagged when another entry fails next to the tag of a deleted expense', async () => {
    // #given
    const device = await deviceWithDeletedTag()
    await logSyncEntry(device.db, device.userId, 'panels', 'unknown', 'create', { id: 'unknown' })
    await syncDevice(d1, device, ['panels create'])

    // #when
    await refresh(copy, PERSON, [...TAG_FAILURE, 'panels create'])

    // #then
    expect(await hasFailedEntries()).toBe(true)
  })

  it('has every expense after a refresh between the batches of a first push', async () => {
    // #given
    const device = await localDevice()
    const start = await place(device)
    for (let i = 0; i < 600; i++) await addExpense(device, start, `Coffee ${i}`)
    const batch = d1.batch.bind(d1)
    vi.spyOn(d1, 'batch').mockImplementationOnce(async (statements) => {
      const results = await batch(statements)
      await refresh(copy, PERSON, ['expenses create'])
      return results as never
    })
    await signInFirstDevice(d1, device, PERSON)

    // #when
    const outcome = await refreshOrRebuild([])

    // #then
    expect(outcome).toBe('rebuilt')
    expect(await count(copy, 'expenses')).toBe(600)
    await expectSameRowsEverywhere([device])
  })

  it('is not rebuilt while nothing new is logged', async () => {
    // #given
    await deviceWithHarmlessFailure()
    await refresh(copy, PERSON, TAG_FAILURE)

    // #when
    const outcomes = [await refreshOrRebuild([]), await refreshOrRebuild([])]

    // #then
    expect(outcomes).toEqual(['refreshed', 'refreshed'])
  })

  it('is rebuilt once when something new is logged', async () => {
    // #given
    const device = await deviceWithHarmlessFailure()
    await refresh(copy, PERSON, TAG_FAILURE)
    await addExpense(device, await place(device), 'Train')
    await syncDevice(d1, device)

    // #when
    const outcomes = [await refreshOrRebuild(TAG_FAILURE), await refreshOrRebuild([])]

    // #then
    expect(outcomes).toEqual(['rebuilt', 'refreshed'])
    await expectSameRowsEverywhere([device], TAG_FAILURE)
  })
})

describe('refreshCopy', () => {
  it('knows the person before anything is logged', async () => {
    // #when
    await refresh(copy)

    // #then
    expect(await copy.query('SELECT id, email, base_currency FROM users')).toEqual([
      { id: PERSON.id, email: PERSON.email, base_currency: PERSON.base_currency },
    ])
  })

  it('reads only entries it has not applied yet', async () => {
    // #given
    const device = await firstDevice(d1, PERSON)
    await refresh(copy)
    await addExpense(device, await place(device), 'Corner Cafe')
    await syncDevice(d1, device)
    const readPage = logReader(d1, PERSON.id)
    const tables: string[] = []

    // #when
    await refreshCopy(copy, PERSON, async (cursor) => {
      const page = await readPage(cursor)
      tables.push(...page.entries.map((entry) => entry.table_name))
      return page
    })

    // #then
    expect(tables).toEqual(['expenses'])
  })

  it.each<[string, () => Promise<void>]>([
    ['a new copy', () => refresh(copy)],
    [
      'a copy from before there was one',
      async () => {
        await refresh(copy)
        await copy.execute('DROP INDEX idx_copy_tags_name')
        await refresh(copy)
      },
    ],
  ])('has an index that finds a tag by its name in %s', async (_name, makeCopy) => {
    // #given
    const device = await firstDevice(d1, PERSON)
    const id = await addExpense(device, await place(device), 'Corner Cafe')
    await syncDevice(d1, device)
    await makeCopy()
    const steps: string[] = []
    const explaining: Database = {
      ...copy,
      query: async <T>(sql: string, values?: unknown[]) => {
        const plan = await copy.query<{ detail: string }>(`EXPLAIN QUERY PLAN ${sql}`, values)
        if (sql.includes('FROM tags WHERE user_id')) steps.push(...plan.map((step) => step.detail))
        return copy.query<T>(sql, values)
      },
    }

    // #when
    await tagExpense(explaining, PERSON.id, id, ['Work'])

    // #then
    expect(steps).toEqual(['SEARCH tags USING INDEX idx_copy_tags_name (user_id=? AND <expr>=?)'])
  })

  it('refuses a copy made by another version of the rules', async () => {
    // #given
    await refresh(copy)
    await copy.execute("UPDATE copy_state SET value = 'another' WHERE key = 'version'")

    // #when
    const refreshed = refresh(copy)

    // #then
    await expect(refreshed).rejects.toBeInstanceOf(CopyOutOfDateError)
  })

  it('refuses a copy made by another version before migrating it', async () => {
    // #given
    await refresh(copy)
    await copy.execute("UPDATE copy_state SET value = 'another' WHERE key = 'version'")
    await copy.execute('DELETE FROM schema_migrations')

    // #when
    const refreshed = refresh(copy)

    // #then
    await expect(refreshed).rejects.toBeInstanceOf(CopyOutOfDateError)
  })

  it("refuses to refresh one person's copy for another", async () => {
    // #given
    const other = testPerson('b')
    const mine = await firstDevice(d1, PERSON)
    await addExpense(mine, await place(mine), 'Corner Cafe')
    await syncDevice(d1, mine)
    await firstDevice(d1, other)
    await refresh(copy)
    const readTheirLog = vi.fn(logReader(d1, other.id))

    // #when
    const refreshed = refreshCopy(copy, other, readTheirLog)

    // #then
    await expect(refreshed).rejects.toBeInstanceOf(WrongPersonError)
    expect(readTheirLog).not.toHaveBeenCalled()
    expect(await copy.query('SELECT id FROM users')).toEqual([{ id: PERSON.id }])
    await expectSameRowsEverywhere([mine])
  })

  it('never mixes two people', async () => {
    // #given
    const other = testPerson('b')
    const mine = await firstDevice(d1, PERSON)
    const theirs = await firstDevice(d1, other)
    await addExpense(mine, await place(mine), 'Corner Cafe')
    await addExpense(theirs, await place(theirs), 'Train')
    await syncDevice(d1, mine)
    await syncDevice(d1, theirs)

    // #when
    const theirCopy = emptyCopy()
    await refresh(theirCopy, other)

    // #then
    await expectSameRowsEverywhere([mine])
    const theirLog = await readWholeLog(d1, other)
    expect(await ledgerRows(theirCopy, theirLog)).toEqual(await ledgerRows(theirs.db, theirLog))
    expect(await copy.query('SELECT description FROM expenses')).toEqual([
      { description: 'Corner Cafe' },
    ])
    expect(await copy.query('SELECT id FROM users')).toEqual([{ id: PERSON.id }])
  })
})
