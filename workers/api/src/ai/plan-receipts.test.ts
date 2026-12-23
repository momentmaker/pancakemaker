import { beforeEach, describe, expect, it } from 'vitest'
import { getEditableExpense, removeExpense } from '@pancakemaker/ledger/expense-actions'
import { changeReceipt, createReceipt, type ReceiptChange } from '@pancakemaker/ledger/receipts'
import { generateRecurringExpenses } from '@pancakemaker/ledger/recurring-generator'
import { saveNewExpense } from '@pancakemaker/ledger/save-expense'
import { createTestD1 } from '../test-d1.js'
import { createTestR2 } from '../test-r2.js'
import { AiLedger } from './ai-ledger.js'
import { findOpenBatch, savedToday } from './batches.js'
import {
  addConnection,
  disconnect,
  MAX_CHANGES_PER_DAY,
  MAX_ENTRIES_PER_DAY,
} from './connections.js'
import type { EditOptions, EditResult } from './edits.js'
import type { Person } from './ledger-copy.js'
import type { ReceiptLink, ReceiptRemoval } from './plan-receipts.js'
import type { ExpenseView } from './reads.js'
import {
  anotherDevice,
  firstDevice,
  nextMoment,
  syncDevice,
  testPerson,
  type TestDevice,
} from './test-device.js'
import { createStorage, expectSameRows, watched, type TestStorage } from './test-ledger.js'

const PERSON = testPerson('a')
const OTHER = testPerson('b')
const CONNECTION = 'connection-a'
const SUMMARY: EditOptions = { summary: 'Sort October receipts' }
const DETAILS = { vendor: 'Corner Cafe', date: '2026-10-05', total: '4.50', currency: 'USD' }

interface Account {
  person: Person
  connection: string
  device: TestDevice
  storage: TestStorage
  ledger: AiLedger
  place: { categoryId: string; panelId: string; monthlyPanelId: string }
}

let d1: D1Database
let beforeSave: () => Promise<void>
let own: Account
let expense: string

beforeEach(async () => {
  d1 = createTestD1().db
  beforeSave = async () => {}
  own = await account(PERSON, CONNECTION)
  expense = await personAdds()
})

async function account(person: Person, connection: string): Promise<Account> {
  const device = await firstDevice(d1, person)
  const storage = createStorage()
  const ledger = new AiLedger(
    { storage } as unknown as DurableObjectState,
    {
      DB: watched(d1, { beforeSave: () => beforeSave() }),
      RECEIPTS: createTestR2().bucket,
    } as ConstructorParameters<typeof AiLedger>[1],
  )
  await addConnection(d1, {
    id: connection,
    userId: person.id,
    clientId: `client-of-${connection}`,
    clientName: 'Example AI',
    redirectHost: 'ai.example.com',
    access: 'edit',
    now: new Date(),
  })
  const [place] = await device.db.query<Account['place']>(
    `SELECT c.id AS categoryId, p.id AS panelId,
            (SELECT id FROM panels WHERE route_id = r.id AND recurrence_type = 'monthly')
              AS monthlyPanelId
     FROM routes r JOIN categories c ON c.route_id = r.id
     JOIN panels p ON p.route_id = r.id AND p.is_default = 1
     WHERE r.type = 'personal' ORDER BY c.sort_order LIMIT 1`,
  )
  return { person, connection, device, storage, ledger, place }
}

async function onDevice<T>(work: () => Promise<T>, { device } = own): Promise<T> {
  await syncDevice(d1, device)
  const result = await work()
  await syncDevice(d1, device)
  await nextMoment()
  return result
}

const personAdds = (description = 'Coffee at Corner Cafe', to = own): Promise<string> =>
  onDevice(async () => {
    const { id } = await saveNewExpense(to.device.db, to.person.id, {
      panelId: to.place.panelId,
      categoryId: to.place.categoryId,
      amount: 450,
      currency: 'USD',
      date: '2026-10-05',
      description,
    })
    return id
  }, to)

const personDeletes = (id: string): Promise<unknown> =>
  onDevice(async () => {
    const { db } = own.device
    await removeExpense(db, PERSON.id, (await getEditableExpense(db, PERSON.id, id))!)
  })

/** A receipt of the person, in the tray without a key. */
const personHas = (
  id: string,
  expenseKey: string | null = null,
  { change = {}, by = own }: { change?: ReceiptChange; by?: Account } = {},
): Promise<string> =>
  onDevice(async () => {
    const { db } = by.device
    const { id: userId } = by.person
    await createReceipt(db, userId, { id, expenseKey, contentType: 'image/jpeg', byteSize: 100 })
    await changeReceipt(db, userId, id, change)
    await d1
      .prepare(
        `INSERT INTO receipt_files (id, user_id, content_type, byte_size, created_at)
         VALUES (?, ?, 'image/jpeg', 100, '2026-10-05T10:00:00.000Z')`,
      )
      .bind(id, userId)
      .run()
    return id
  }, by)

async function view(id: string, { ledger, person } = own): Promise<ExpenseView> {
  const { expenses } = await ledger.search(person, { limit: 100 })
  return expenses.find((found) => found.id === id)!
}

const versionOf = async (id: string): Promise<string> => (await view(id)).version

async function link(
  item: Omit<ReceiptLink, 'version' | 'expense_id'> & Partial<ReceiptLink>,
  options = SUMMARY,
): Promise<EditResult> {
  const expense_id = item.expense_id ?? expense
  const version = item.version ?? (await view(expense_id))?.version ?? 'unknown'
  const input = { ...item, expense_id, version }
  const result = await own.ledger.linkReceipt(PERSON, CONNECTION, input, options)
  await nextMoment()
  return result
}

async function removeReceipt(
  receipt_id: string,
  { options = SUMMARY, ...item }: Partial<ReceiptRemoval> & { options?: EditOptions } = {},
): Promise<EditResult> {
  const expense_id = item.expense_id ?? expense
  const version = item.version ?? (await view(expense_id))?.version ?? 'unknown'
  const input = { receipt_id, expense_id, version }
  const result = await own.ledger.removeReceipt(PERSON, CONNECTION, input, options)
  await nextMoment()
  return result
}

async function aiExpects(file_name: string, extra = false, expense_id = expense): Promise<string> {
  const items = [{ expense_id, file_name, extra }]
  const { receipts, problems } = await own.ledger.expectReceipts(PERSON, CONNECTION, items, SUMMARY)
  expect(problems).toEqual([])
  await nextMoment()
  return receipts[0].id!
}

type Row = Record<string, unknown>

const rowsOf = async (table: string): Promise<Row[]> =>
  (await d1.prepare(`SELECT * FROM ${table} ORDER BY rowid`).bind().all<Row>()).results

const everythingSaved = (): Promise<unknown[]> =>
  Promise.all(
    [
      'sync_log',
      'ai_batches',
      'ai_batch_changes',
      'ai_usage',
      'ai_expected_receipts',
      'receipt_files',
    ].map(rowsOf),
  )

const waitingFiles = async (): Promise<unknown[]> =>
  (await rowsOf('ai_expected_receipts')).map((row) => row.file_name)

const erasedAt = async (receipt: string): Promise<unknown> =>
  (await rowsOf('receipt_files')).find((row) => row.id === receipt)?.deleted_at

/** The receipt as another device has it after a sync. */
async function onPhone(id: string): Promise<Row> {
  const phone = await anotherDevice(d1, PERSON)
  const [row] = await phone.db.query<Row>('SELECT * FROM receipts WHERE id = ?', [id])
  return row
}

const everywhere = async (): Promise<void> =>
  expectSameRows(d1, PERSON, [own.device, await anotherDevice(d1, PERSON)], own)

const saved = (change: object): object => ({
  status: 'saved',
  batch: expect.any(String),
  changes: [{ item: 0, type: 'receipt', version: expect.any(String), ...change }],
  skipped: [],
  possible_duplicates: [],
  problems: [],
})

const problem = (...messages: string[]): object => ({
  status: 'nothing_saved',
  batch: null,
  changes: [],
  skipped: [],
  possible_duplicates: [],
  problems: messages.map((message) => ({ item: 0, message })),
})

const UNKNOWN_EXPENSE =
  'No expense has this ID. It may have been deleted. Use search_expenses to find it'
const UNKNOWN_RECEIPT =
  'No receipt has this ID. It may have been removed. Use list_receipts for receipts that aren’t on an expense, and search_expenses for those of an expense'
const CHANGED_EXPENSE =
  'This expense changed since you read it. Look at current, and use its version if the change is still right'
const HAS_RECEIPT = 'This expense already has a receipt. Set extra if this is another one'

describe('linking a receipt from the tray', () => {
  it('puts it on the expense and gives the new version of the expense', async () => {
    // #given
    await personHas('receipt-1')
    const { version } = await view(expense)

    // #when
    const result = await link({ receipt_id: 'receipt-1' })

    // #then
    expect(result).toEqual(
      saved({
        kind: 'changed',
        id: 'receipt-1',
        before: { expense_id: null, expense: null },
        after: { expense_id: expense, expense: 'Coffee at Corner Cafe' },
      }),
    )
    expect(await view(expense)).toMatchObject({
      receipts: ['receipt-1'],
      version: result.changes[0].version,
    })
    expect(result.changes[0].version).not.toBe(version)
    expect(await onPhone('receipt-1')).toMatchObject({ expense_key: expense, scan_status: 'none' })
    await everywhere()
  })

  it('replaces the details that are given, which are then read and clear, and no others', async () => {
    // #given
    await personHas('receipt-1', null, {
      change: {
        vendor: 'Cafe',
        receipt_date: '2026-10-05',
        total: 45,
        currency: 'USD',
        sales_tax: 5,
        unclear: '["vendor","total","sales_tax"]',
        scan_status: 'failed',
      },
    })

    // #when
    const result = await link({ receipt_id: 'receipt-1', vendor: ' Corner Cafe ', total: '4.50' })

    // #then
    expect(result.changes[0]).toMatchObject({
      before: { vendor: 'Cafe', total: '0.45' },
      after: { vendor: 'Corner Cafe', total: '4.50' },
    })
    expect(await onPhone('receipt-1')).toMatchObject({
      vendor: 'Corner Cafe',
      receipt_date: '2026-10-05',
      total: 450,
      currency: 'USD',
      sales_tax: 5,
      unclear: '["sales_tax"]',
      scan_status: 'done',
    })
  })

  it('works for a charge of a series, which another device can know by another ID', async () => {
    // #given
    const { device, place } = own
    const charge = await onDevice(async () => {
      const { id } = await saveNewExpense(device.db, PERSON.id, {
        panelId: place.monthlyPanelId,
        categoryId: place.categoryId,
        amount: 1500,
        currency: 'USD',
        date: '2026-08-05',
        isRecurring: true,
        recurrenceType: 'monthly',
        recurrenceDay: 5,
      })
      await generateRecurringExpenses(device.db, '2026-09-20')
      const [row] = await device.db.query<{ id: string; key: string }>(
        `SELECT id, source_expense_id || ':' || date AS key FROM expenses
         WHERE source_expense_id = ?`,
        [id],
      )
      return row
    })
    await personHas('receipt-1')

    // #when
    const result = await link({ receipt_id: 'receipt-1', expense_id: charge.id })

    // #then
    expect(result.status).toBe('saved')
    expect(await onPhone('receipt-1')).toMatchObject({ expense_key: charge.key })
    expect(await view(charge.id)).toMatchObject({ receipts: ['receipt-1'] })
  })

  it('works when the expense it was on is gone', async () => {
    // #given
    const gone = await personAdds('Lunch')
    await personHas('receipt-1', gone)
    await personDeletes(gone)
    await onDevice(() => changeReceipt(own.device.db, PERSON.id, 'receipt-1', { deleted_at: null }))

    // #then
    const move = { receipt_id: 'receipt-1', from_expense_id: await personAdds('Tea') }
    expect(await link(move)).toEqual(
      problem(
        'This receipt isn’t on that expense any more. The expense it was on is deleted. If it ' +
          'should still go on the new expense, call again without from_expense_id',
      ),
    )
    const preview = await link({ ...move, from_expense_id: gone }, { preview: true })
    expect(preview.status).toBe('preview')
    expect((await link({ receipt_id: 'receipt-1' })).status).toBe('saved')
    expect(await view(expense)).toMatchObject({ receipts: ['receipt-1'] })
  })

  it('starts again when a device removed the receipt meanwhile', async () => {
    // #given
    await personHas('receipt-1')
    const version = await versionOf(expense)
    beforeSave = async () => {
      beforeSave = async () => {}
      await onDevice(() =>
        changeReceipt(own.device.db, PERSON.id, 'receipt-1', {
          deleted_at: new Date().toISOString(),
        }),
      )
    }

    // #then
    expect(await link({ receipt_id: 'receipt-1', version })).toEqual(problem(UNKNOWN_RECEIPT))
  })
})

describe('a receipt that is on an expense', () => {
  let lunch: string

  beforeEach(async () => {
    lunch = await personAdds('Lunch')
    await personHas('receipt-1', lunch, { change: { vendor: 'Corner Cafe' } })
  })

  it('stays there, and the problem names that expense', async () => {
    // #given
    const onLunch = problem(
      `This receipt is on another expense, ${lunch}. To move it, give that ID as from_expense_id`,
    )
    const saved = await everythingSaved()

    // #then
    expect(await link({ receipt_id: 'receipt-1' })).toEqual(onLunch)
    expect(await link({ receipt_id: 'receipt-1', from_expense_id: expense })).toEqual(onLunch)
    expect(await everythingSaved()).toEqual(saved)
  })

  it('moves when that expense is given', async () => {
    // #when
    const result = await link({ receipt_id: 'receipt-1', from_expense_id: lunch })

    // #then
    expect(result).toEqual(
      saved({
        kind: 'changed',
        id: 'receipt-1',
        before: { expense_id: lunch, expense: 'Lunch' },
        after: { expense_id: expense, expense: 'Coffee at Corner Cafe' },
      }),
    )
    expect([(await view(lunch)).receipts, (await view(expense)).receipts]).toEqual([
      [],
      ['receipt-1'],
    ])
    await everywhere()
  })

  it('is skipped on that same expense without anything new', async () => {
    // #given
    const skipped = {
      ...problem(),
      skipped: [{ item: 0, id: 'receipt-1', reason: 'no_change' }],
    }

    // #then
    expect(await link({ receipt_id: 'receipt-1', expense_id: lunch })).toEqual(skipped)
    expect(
      await link({ receipt_id: 'receipt-1', expense_id: lunch, vendor: 'Corner Cafe ' }),
    ).toEqual(skipped)
  })

  it('takes new details there, also when the expense has another receipt', async () => {
    // #given
    await personHas('receipt-2', lunch)
    const { version } = await view(lunch)

    // #when
    const result = await link({ receipt_id: 'receipt-1', expense_id: lunch, ...DETAILS })

    // #then
    expect(result).toEqual(
      saved({
        kind: 'changed',
        id: 'receipt-1',
        version,
        before: { date: null, total: null, currency: null },
        after: { date: '2026-10-05', total: '4.50', currency: 'USD' },
      }),
    )
    expect(await onPhone('receipt-1')).toMatchObject({ expense_key: lunch, scan_status: 'done' })
  })

  it('stays where it is now when it isn’t on the expense that is given', async () => {
    // #given
    await onDevice(() =>
      changeReceipt(own.device.db, PERSON.id, 'receipt-1', { expense_key: null }),
    )
    const saved = await everythingSaved()

    // #then
    expect(await link({ receipt_id: 'receipt-1', from_expense_id: lunch })).toEqual(
      problem(
        'This receipt isn’t on that expense any more. It’s in Receipts to review now. If it ' +
          'should still go on the new expense, call again without from_expense_id',
      ),
    )
    expect(await everythingSaved()).toEqual(saved)
    expect((await link({ receipt_id: 'receipt-1' })).status).toBe('saved')
  })

  it('goes to an expense that has another one only as an extra', async () => {
    // #given
    await personHas('receipt-2', expense)
    const move = { receipt_id: 'receipt-1', from_expense_id: lunch }

    // #then
    expect(await link(move)).toEqual(problem(HAS_RECEIPT))
    expect((await link({ ...move, extra: true })).status).toBe('saved')
    expect((await view(expense)).receipts).toEqual(['receipt-1', 'receipt-2'])
  })
})

describe('what is wrong with a link', () => {
  it('is an unknown, removed or another person’s receipt', async () => {
    // #given
    const other = await account(OTHER, 'connection-b')
    await personHas('receipt-of-b', null, { by: other })
    await personHas('removed', null, { change: { deleted_at: '2026-10-05T10:00:00.000Z' } })

    // #then
    for (const receipt_id of ['unknown', 'removed', 'receipt-of-b']) {
      expect(await link({ receipt_id })).toEqual(problem(UNKNOWN_RECEIPT))
    }
  })

  it('is an unknown, deleted or another person’s expense', async () => {
    // #given
    const other = await account(OTHER, 'connection-b')
    const theirs = await personAdds('Tea', other)
    const deleted = await personAdds('Lunch')
    await personDeletes(deleted)
    await personHas('receipt-1')

    // #then
    for (const expense_id of ['unknown', theirs, deleted]) {
      expect(await link({ receipt_id: 'receipt-1', expense_id })).toEqual(problem(UNKNOWN_EXPENSE))
    }
  })

  it('is an expense that changed, which comes as it is now', async () => {
    // #given
    const { version } = await view(expense)
    await personHas('receipt-2', expense)
    await personHas('receipt-1')

    // #then
    expect(await link({ receipt_id: 'receipt-1', version, extra: true })).toEqual({
      ...problem(),
      problems: [{ item: 0, message: CHANGED_EXPENSE, current: await view(expense) }],
    })
  })

  it.each<[Partial<ReceiptLink>, string]>([
    [{ vendor: 'x'.repeat(201) }, 'vendor can have at most 200 characters'],
    [{ date: '5 October' }, 'date must be a date like 2026-01-31'],
    [
      { total: '-1', currency: 'USD' },
      'total must be 0 or more, in digits without commas, with a point before any decimals and at most two of them, like 12 or 12.50',
    ],
    [{ total: '4.50' }, 'total needs a currency. Give currency too'],
    [{ total: '4.50', currency: 'dollars' }, 'currency must be a code like USD'],
  ])('is %j', async (values, message) => {
    // #given
    await personHas('receipt-1')

    // #then
    expect(await link({ receipt_id: 'receipt-1', ...values })).toEqual(problem(message))
  })

  it('is listed all at once, and nothing is saved', async () => {
    // #given
    const saved = await everythingSaved()

    // #then
    expect(await link({ receipt_id: 'unknown', expense_id: 'unknown', date: 'today' })).toEqual(
      problem('date must be a date like 2026-01-31', UNKNOWN_RECEIPT, UNKNOWN_EXPENSE),
    )
    expect(await everythingSaved()).toEqual(saved)
  })
})

describe('the file an expense waits for', () => {
  const storeFile = (id: string): Promise<unknown> =>
    d1
      .prepare(
        `INSERT INTO receipt_files (id, user_id, content_type, byte_size, created_at)
         VALUES (?, ?, 'image/jpeg', 100, '2026-10-05T10:00:00.000Z')`,
      )
      .bind(id, PERSON.id)
      .run()

  it('isn’t awaited any more after a link, but extra ones and those of others are', async () => {
    // #given
    const lunch = await personAdds('Lunch')
    const main = await aiExpects('cafe.jpg')
    const extra = await aiExpects('tip.jpg', true)
    await aiExpects('lunch.jpg', false, lunch)
    await Promise.all([main, extra].map(storeFile))
    await personHas('receipt-1')

    // #when
    await link({ receipt_id: 'receipt-1' })

    // #then
    expect(await waitingFiles()).toEqual(['tip.jpg', 'lunch.jpg'])
    expect([await erasedAt(main), await erasedAt(extra)]).toEqual([expect.any(String), null])
    const file = { bytes: new ArrayBuffer(10), contentType: 'image/jpeg' } as const
    expect(await own.ledger.receiveReceipt(PERSON, null, main, file)).toEqual({
      status: 'refused',
      code: 'not_expected',
    })
  })

  it('is awaited still when it goes with a receipt that is taken away or only corrected', async () => {
    // #given
    const lunch = await personAdds('Lunch')
    const lunchFile = await aiExpects('lunch.jpg', false, lunch)
    await personHas('receipt-1', lunch)

    // #when
    await link({ receipt_id: 'receipt-1', expense_id: lunch, ...DETAILS })
    await link({ receipt_id: 'receipt-1', from_expense_id: lunch })

    // #then
    expect(await waitingFiles()).toEqual(['lunch.jpg'])
    expect(await erasedAt(lunchFile)).toBeUndefined()
  })

  it('keeps the row of one that arrived, and those of another person', async () => {
    // #given
    const received = await aiExpects('cafe.jpg')
    await d1
      .prepare('UPDATE ai_expected_receipts SET received_at = ? WHERE id = ?')
      .bind('2026-10-05T10:00:00.000Z', received)
      .run()
    await d1
      .prepare(
        `INSERT INTO ai_expected_receipts (id, user_id, batch_id, expense_key, file_name, created_at)
         VALUES ('of-b', ?, 'batch-b', ?, 'theirs.jpg', '2026-10-05T10:00:00.000Z')`,
      )
      .bind(OTHER.id, expense)
      .run()
    await personHas('receipt-1')

    // #when
    await link({ receipt_id: 'receipt-1' })

    // #then
    expect(await waitingFiles()).toEqual(['cafe.jpg', 'theirs.jpg'])
  })

  it('is still awaited after a preview and after a save that failed', async () => {
    // #given
    await aiExpects('cafe.jpg')
    await personHas('receipt-1')

    // #when
    await link({ receipt_id: 'receipt-1' }, { preview: true })
    beforeSave = async () => {
      await disconnect(d1, PERSON.id, CONNECTION, new Date())
    }
    const failed = link({ receipt_id: 'receipt-1' })

    // #then
    await expect(failed).rejects.toMatchObject({ name: 'EditingEndedError' })
    expect(await waitingFiles()).toEqual(['cafe.jpg'])
  })
})

describe('removing a receipt', () => {
  it('takes it off the expense and marks its file, which is erased after 30 days', async () => {
    // #given
    await personHas('receipt-1', expense, { change: { vendor: 'Corner Cafe' } })
    await personHas('receipt-2', expense)

    // #when
    const result = await removeReceipt('receipt-1')

    // #then
    expect(result).toEqual(
      saved({
        kind: 'deleted',
        id: 'receipt-1',
        before: {
          expense_id: expense,
          expense: 'Coffee at Corner Cafe',
          vendor: 'Corner Cafe',
          date: null,
          total: null,
          currency: null,
        },
        after: null,
      }),
    )
    expect(await view(expense)).toMatchObject({
      receipts: ['receipt-2'],
      version: result.changes[0].version,
    })
    expect(await onPhone('receipt-1')).toMatchObject({
      expense_key: expense,
      deleted_at: expect.any(String),
    })
    expect([await erasedAt('receipt-1'), await erasedAt('receipt-2')]).toEqual([
      expect.any(String),
      null,
    ])
    await everywhere()
  })

  it('works only for one that is on this expense', async () => {
    // #given
    const lunch = await personAdds('Lunch')
    await personHas('on-lunch', lunch)
    await personHas('in-tray')
    const saved = await everythingSaved()

    // #then
    expect(await removeReceipt('on-lunch')).toEqual(
      problem(
        `This receipt is on another expense, ${lunch}. To remove it, give that expense_id and its version`,
      ),
    )
    expect(await removeReceipt('in-tray')).toEqual(
      problem(
        'This receipt isn’t on an expense. The person can remove it in Pancakemaker, under Receipts to review',
      ),
    )
    expect(await everythingSaved()).toEqual(saved)
  })

  it('needs a receipt and an expense of the person, as they are now', async () => {
    // #given
    const other = await account(OTHER, 'connection-b')
    const theirs = await personAdds('Tea', other)
    await personHas('receipt-of-b', theirs, { by: other })
    const { version } = await view(expense)
    await personHas('receipt-1', expense)

    // #then
    expect(await removeReceipt('receipt-of-b')).toEqual(problem(UNKNOWN_RECEIPT))
    expect(await removeReceipt('receipt-of-b', { expense_id: theirs, version })).toEqual(
      problem(UNKNOWN_RECEIPT, UNKNOWN_EXPENSE),
    )
    expect(await removeReceipt('receipt-1', { version })).toEqual({
      ...problem(),
      problems: [{ item: 0, message: CHANGED_EXPENSE, current: await view(expense) }],
    })
  })
})

describe('a preview', () => {
  it.each<[string, (options: EditOptions) => Promise<EditResult>]>([
    ['a link', (options) => link({ receipt_id: 'in-tray', extra: true, ...DETAILS }, options)],
    ['a removal', (options) => removeReceipt('on-expense', { options })],
  ])('of %s shows what is then saved, and saves nothing', async (_name, act) => {
    // #given
    await personHas('in-tray')
    await personHas('on-expense', expense)
    const before = await everythingSaved()

    // #when
    const preview = await act({ preview: true })

    // #then
    expect(await everythingSaved()).toEqual(before)
    const result = await act(SUMMARY)
    expect(result.status).toBe('saved')
    expect(preview).toEqual({
      ...result,
      status: 'preview',
      batch: null,
      changes: result.changes.map((change) => ({ ...change, version: null })),
    })
  })
})

describe('the limits', () => {
  it('count each link and each removal as one change and one log entry', async () => {
    // #given
    await personHas('receipt-1')
    const now = new Date()
    const { batch } = await link({ receipt_id: 'receipt-1', ...DETAILS })

    // #when
    await removeReceipt('receipt-1', { options: { batch: batch! } })

    // #then
    const two = { changes: 2, entries: 2 }
    const where = { userId: PERSON.id, connectionId: CONNECTION, batch: batch!, now }
    expect(await findOpenBatch(d1, where)).toEqual(two)
    expect(await savedToday(d1, PERSON.id, now)).toEqual(two)
  })

  it.each([
    ['changes', MAX_CHANGES_PER_DAY],
    ['entries', MAX_ENTRIES_PER_DAY],
  ])('of a day hold for %s, in a preview too', async (column, limit) => {
    // #given
    await personHas('receipt-1')
    await personHas('receipt-2')
    await link({ receipt_id: 'receipt-1' })
    await d1.prepare(`UPDATE ai_usage SET ${column} = ?`).bind(limit).run()
    const more = { receipt_id: 'receipt-2', extra: true }

    // #then
    for (const options of [SUMMARY, { preview: true }]) {
      await expect(link(more, options)).rejects.toThrow('Today’s limit of')
      await expect(removeReceipt('receipt-1', { options })).rejects.toThrow('Today’s limit of')
    }
  })
})
