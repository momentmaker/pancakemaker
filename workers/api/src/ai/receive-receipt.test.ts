import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  editExpense,
  getEditableExpense,
  removeExpense,
} from '@pancakemaker/ledger/expense-actions'
import { saveExpenseReview } from '@pancakemaker/ledger/expense-reviews'
import { deleteGroup } from '@pancakemaker/ledger/group-deletes'
import type { DatabaseRow } from '@pancakemaker/ledger/interface'
import { changeReceipt, createReceipt, getUnlinkedReceipts } from '@pancakemaker/ledger/receipts'
import { generateRecurringExpenses } from '@pancakemaker/ledger/recurring-generator'
import { saveNewExpense } from '@pancakemaker/ledger/save-expense'
import { createTestD1 } from '../test-d1.js'
import { createTestR2, type TestR2 } from '../test-r2.js'
import { AiLedger } from './ai-ledger.js'
import { getBatch, listChanges, savedToday, type BatchView } from './batches.js'
import { addConnection, disconnect } from './connections.js'
import type { EditOptions } from './edits.js'
import { eraseOldExpected, EXPECTED_DAYS } from './expected-receipts.js'
import type { ReceiptToExpect } from './plan-expected.js'
import type { ReceivedFile, ReceivedReceipt, ReceiveRefusal } from './receive-receipt.js'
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
const SUMMARY: EditOptions = { summary: 'Add October receipts' }
const DAY_MS = 24 * 60 * 60 * 1000
const DETAILS = { vendor: 'Corner Cafe', date: '2026-10-05', total: '4.50', currency: 'USD' }
const NOT_EXPECTED = { status: 'refused', code: 'not_expected' }
const ALREADY_RECEIVED = { status: 'refused', code: 'already_received' }

const JPEG: ReceivedFile = {
  bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2]).buffer,
  contentType: 'image/jpeg',
}
const PDF: ReceivedFile = {
  bytes: new TextEncoder().encode('%PDF-1.7\n%test').buffer as ArrayBuffer,
  contentType: 'application/pdf',
}

let d1: D1Database
let r2: TestR2
let laptop: TestDevice
let phone: TestDevice
let storage: TestStorage
let ledger: AiLedger
let beforeSave: () => Promise<void>
let place: { categoryId: string; category: string; panelId: string; monthlyPanelId: string }

beforeEach(async () => {
  d1 = createTestD1().db
  r2 = createTestR2()
  beforeSave = async () => {}
  laptop = await firstDevice(d1, PERSON)
  phone = await anotherDevice(d1, PERSON)
  storage = createStorage()
  ledger = ledgerWith(storage)
  await connect(CONNECTION)
  ;[place] = await laptop.db.query<typeof place>(
    `SELECT c.id AS categoryId, c.name AS category, p.id AS panelId,
            (SELECT id FROM panels WHERE route_id = r.id AND recurrence_type = 'monthly')
              AS monthlyPanelId
     FROM routes r JOIN categories c ON c.route_id = r.id
     JOIN panels p ON p.route_id = r.id AND p.is_default = 1
     WHERE r.type = 'personal' ORDER BY c.sort_order LIMIT 1`,
  )
})

afterEach(() => {
  vi.useRealTimers()
})

const ledgerWith = (from: TestStorage, settings: object = {}): AiLedger =>
  new AiLedger(
    { storage: from } as unknown as DurableObjectState,
    {
      DB: watched(d1, { beforeSave: () => beforeSave() }),
      RECEIPTS: r2.bucket,
      ...settings,
    } as ConstructorParameters<typeof AiLedger>[1],
  )

const connect = (id: string): Promise<void> =>
  addConnection(d1, {
    id,
    userId: PERSON.id,
    clientId: `client-of-${id}`,
    clientName: 'Example AI',
    redirectHost: 'ai.example.com',
    access: 'edit',
    now: new Date(),
  })

const daysLater = (days: number): void => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(Date.now() + days * DAY_MS) })
}

async function onLaptop<T>(work: () => Promise<T>): Promise<T> {
  await syncDevice(d1, laptop)
  const result = await work()
  await syncDevice(d1, laptop)
  await nextMoment()
  return result
}

const personAdds = (values: { date?: string; description?: string } = {}): Promise<string> =>
  onLaptop(async () => {
    const { id } = await saveNewExpense(laptop.db, PERSON.id, {
      panelId: place.panelId,
      categoryId: place.categoryId,
      amount: 450,
      currency: 'USD',
      date: '2026-10-05',
      description: 'Coffee at Corner Cafe',
      ...values,
    })
    return id
  })

const live = async (id: string) => (await getEditableExpense(laptop.db, PERSON.id, id))!

async function editOnLaptop(
  id: string,
  values: { amount: number; description?: string },
): Promise<void> {
  const expense = await live(id)
  await editExpense(laptop.db, PERSON.id, expense, {
    date: expense.date,
    panelId: expense.panel_id,
    categoryId: expense.category_id,
    description: expense.description ?? '',
    ...values,
  })
}

const personDeletes = (id: string): Promise<unknown> =>
  onLaptop(async () => removeExpense(laptop.db, PERSON.id, await live(id)))

const personAttaches = (receipt: string, expenseKey: string): Promise<unknown> =>
  onLaptop(() =>
    createReceipt(laptop.db, PERSON.id, {
      id: receipt,
      expenseKey,
      contentType: 'image/jpeg',
      byteSize: 100,
    }),
  )

async function aiAdds(): Promise<{ id: string; batch: string }> {
  const item = { date: '2026-10-05', amount: '4.50', currency: 'USD' }
  const { batch, changes } = await ledger.addExpenses(
    PERSON,
    CONNECTION,
    [{ ...item, category_id: place.categoryId }],
    SUMMARY,
  )
  await nextMoment()
  return { id: changes[0].id!, batch: batch! }
}

async function aiExpects(
  expense: string,
  {
    options = SUMMARY,
    by = CONNECTION,
    ...item
  }: Partial<ReceiptToExpect> & {
    options?: EditOptions
    by?: string
  } = {},
): Promise<{ id: string; batch: string }> {
  const { batch, receipts, problems } = await ledger.expectReceipts(
    PERSON,
    by,
    [{ expense_id: expense, file_name: 'cafe.jpg', ...item }],
    options,
  )
  expect(problems).toEqual([])
  await nextMoment()
  return { id: receipts[0].id!, batch: batch! }
}

type Received = Promise<ReceivedReceipt | ReceiveRefusal>

const aiSends = (id: string, file = JPEG): Received =>
  ledger.receiveReceipt(PERSON, CONNECTION, id, file)
const personSends = (id: string, file = JPEG): Received =>
  ledger.receiveReceipt(PERSON, null, id, file)

async function onPhone(id: string): Promise<DatabaseRow | undefined> {
  await syncDevice(d1, phone)
  const [row] = await phone.db.query('SELECT * FROM receipts WHERE id = ?', [id])
  return row
}

async function receiptsOnPhone(expenseKey: string): Promise<unknown[]> {
  await syncDevice(d1, phone)
  const rows = await phone.db.query<{ id: string }>(
    'SELECT id FROM receipts WHERE expense_key = ? AND deleted_at IS NULL',
    [expenseKey],
  )
  return rows.map((row) => row.id)
}

const rowsOf = async (table: string): Promise<Record<string, unknown>[]> =>
  (await d1.prepare(`SELECT * FROM ${table}`).bind().all<Record<string, unknown>>()).results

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

const storedFile = (id: string): ArrayBuffer | undefined => r2.objects.get(`${PERSON.id}/${id}`)

const batchOf = (id: string): Promise<BatchView | null> => getBatch(d1, PERSON.id, id, new Date())

const everywhere = (): Promise<void> =>
  expectSameRows(d1, PERSON, [laptop, phone], { ledger, storage })

async function failSaves(): Promise<() => Promise<unknown>> {
  await d1
    .prepare(
      `CREATE TRIGGER fail BEFORE UPDATE OF received_at ON ai_expected_receipts
       BEGIN SELECT RAISE(ABORT, 'failed'); END`,
    )
    .bind()
    .run()
  return () => d1.prepare('DROP TRIGGER fail').bind().run()
}

describe('receiving a file', () => {
  it.each<[string, (id: string) => Received]>([
    ['an AI', aiSends],
    ['the person', personSends],
  ])('from %s puts it on the expense as part of the batch', async (_name, send) => {
    // #given
    const expense = await personAdds()
    const { id, batch } = await aiExpects(expense, DETAILS)

    // #when
    const result = await send(id)

    // #then
    const [found] = (await ledger.search(PERSON, {})).expenses
    expect(result).toEqual({
      status: 'attached',
      receipt_id: id,
      expense: { id: expense, version: found.version },
    })
    expect(found.receipts).toEqual([id])
    expect(await onPhone(id)).toMatchObject({
      expense_key: expense,
      content_type: 'image/jpeg',
      byte_size: 6,
      vendor: 'Corner Cafe',
      receipt_date: '2026-10-05',
      total: 450,
      currency: 'USD',
      scan_status: 'done',
      deleted_at: null,
    })
    expect(storedFile(id)).toEqual(JPEG.bytes)
    expect(await rowsOf('receipt_files')).toMatchObject([
      { id, user_id: PERSON.id, content_type: 'image/jpeg', byte_size: 6, deleted_at: null },
    ])
    expect(await batchOf(batch)).toMatchObject({ changes: 1, not_undone: 1, waiting_receipts: 0 })
    expect((await listChanges(d1, PERSON.id, batch, {})).changes).toEqual([
      {
        table: 'receipts',
        id,
        before: null,
        after: {
          expense_key: expense,
          expense_id: expense,
          expense: 'Coffee at Corner Cafe',
          vendor: 'Corner Cafe',
          date: '2026-10-05',
          total: 450,
          currency: 'USD',
          scan_status: 'done',
          unclear: [],
        },
        change_id: expect.any(Number),
        undone: false,
      },
    ])
    expect(await rowsOf('ai_expected_receipts')).toMatchObject([
      { id, received_at: expect.any(String) },
    ])
    await everywhere()
  })

  it.each<[string, Partial<ReceiptToExpect>, string]>([
    ['a vendor', { vendor: 'Corner Cafe' }, 'done'],
    ['a date', { date: '2026-10-05' }, 'done'],
    ['a total', { total: '0', currency: 'USD' }, 'done'],
    ['only a currency', { currency: 'USD' }, 'none'],
    ['no details', {}, 'none'],
  ])('with %s (%j) has scan_status %s', async (_name, details, status) => {
    // #given
    const { id } = await aiExpects(await personAdds(), details)

    // #when
    await aiSends(id)

    // #then
    expect(await onPhone(id)).toMatchObject({ scan_status: status })
  })

  it('counts nothing again, for the day or the batch', async () => {
    // #given
    const { id, batch } = await aiExpects(await personAdds())
    const today = await savedToday(d1, PERSON.id, new Date())
    const [{ entries }] = await rowsOf('ai_batches')

    // #when
    await aiSends(id)

    // #then
    expect(await savedToday(d1, PERSON.id, new Date())).toEqual(today)
    expect(await rowsOf('ai_batches')).toMatchObject([{ id: batch, entries }])
  })

  it('finds a charge of a series by its series and date', async () => {
    // #given
    const first = await onLaptop(async () => {
      const { id } = await saveNewExpense(laptop.db, PERSON.id, {
        panelId: place.monthlyPanelId,
        categoryId: place.categoryId,
        amount: 1500,
        currency: 'USD',
        date: '2026-09-05',
        description: 'Gym',
        isRecurring: true,
        recurrenceType: 'monthly',
        recurrenceDay: 5,
      })
      await generateRecurringExpenses(laptop.db, '2026-10-20')
      return id
    })
    const [charge] = await laptop.db.query<{ id: string }>(
      'SELECT id FROM expenses WHERE source_expense_id = ?',
      [first],
    )
    const { id } = await aiExpects(charge.id)

    // #then
    expect(await aiSends(id)).toMatchObject({ status: 'attached', expense: { id: charge.id } })
    expect(await receiptsOnPhone(`${first}:2026-10-05`)).toEqual([id])
  })

  it('goes to the tray when the expense was deleted, still as part of the batch', async () => {
    // #given
    const expense = await personAdds()
    const { id, batch } = await aiExpects(expense, DETAILS)
    await personDeletes(expense)

    // #when
    const result = await personSends(id)

    // #then
    expect(result).toEqual({ status: 'in_tray', receipt_id: id, expense: null })
    expect(await onPhone(id)).toMatchObject({
      expense_key: null,
      vendor: 'Corner Cafe',
      deleted_at: null,
    })
    expect(await batchOf(batch)).toMatchObject({ changes: 1 })
    await everywhere()
  })

  it('goes to the tray when a device had deleted the expense but not synced yet', async () => {
    // #given
    const expense = await personAdds()
    const { id } = await aiExpects(expense)
    await syncDevice(d1, laptop)
    await removeExpense(laptop.db, PERSON.id, await live(expense))

    // #when
    expect(await aiSends(id)).toMatchObject({ status: 'attached' })
    for (const device of [laptop, phone]) await syncDevice(d1, device)

    // #then
    const { receipts } = await ledger.trayReceipts(PERSON)
    expect(receipts.map((receipt) => receipt.id)).toEqual([id])
    for (const { db } of [laptop, phone]) {
      expect((await getUnlinkedReceipts(db)).map((receipt) => receipt.id)).toEqual([id])
    }
    await everywhere()
  })

  it('goes to an expense that got a receipt meanwhile too', async () => {
    // #given
    const expense = await personAdds()
    const { id } = await aiExpects(expense)
    await personAttaches('receipt-1', expense)

    // #when
    await personSends(id)

    // #then
    expect((await receiptsOnPhone(expense)).sort()).toEqual([id, 'receipt-1'].sort())
  })

  it('starts again when a device deletes the expense meanwhile', async () => {
    // #given
    const expense = await personAdds()
    const { id } = await aiExpects(expense)
    let saves = 0
    beforeSave = async () => {
      saves += 1
      if (saves === 1) await personDeletes(expense)
    }

    // #then
    expect(await aiSends(id)).toMatchObject({ status: 'in_tray' })
    expect(await onPhone(id)).toMatchObject({ expense_key: null })
    expect(await rowsOf('ai_batch_changes')).toHaveLength(1)
    await everywhere()
  })
})

describe('a file that isn’t accepted', () => {
  const unchanged = async (send: () => Received, refusal: object): Promise<void> => {
    const before = await everythingSaved()
    const files = [...r2.objects]
    expect(await send()).toEqual(refusal)
    expect(await everythingSaved()).toEqual(before)
    expect([...r2.objects]).toEqual(files)
  }

  it('is one with an unknown ID', async () => {
    await unchanged(() => aiSends('unknown'), NOT_EXPECTED)
  })

  it('is one for another person', async () => {
    // #given
    const { id } = await aiExpects(await personAdds())
    await firstDevice(d1, OTHER)
    const theirs = ledgerWith(createStorage())

    // #then
    await unchanged(() => theirs.receiveReceipt(OTHER, null, id, JPEG), NOT_EXPECTED)
  })

  it('is one that arrived already, also when the file is another', async () => {
    // #given
    const { id } = await aiExpects(await personAdds())
    await aiSends(id)

    // #then
    await unchanged(() => aiSends(id, PDF), ALREADY_RECEIVED)
    await unchanged(() => personSends(id), ALREADY_RECEIVED)
  })

  it('is the second of two sent at the same time', async () => {
    // #given
    const expense = await personAdds()
    const { id } = await aiExpects(expense)

    // #when
    const results = await Promise.all([aiSends(id), personSends(id, PDF)])

    // #then
    expect(results).toMatchObject([{ status: 'attached' }, ALREADY_RECEIVED])
    expect(await receiptsOnPhone(expense)).toEqual([id])
    expect(await rowsOf('ai_batch_changes')).toHaveLength(1)
    expect(storedFile(id)).toEqual(JPEG.bytes)
  })

  it('never replaces the file of a receipt that exists', async () => {
    // #given
    const expense = await personAdds()
    const { id } = await aiExpects(expense)
    await personAttaches(id, expense)

    // #then
    await unchanged(() => aiSends(id), ALREADY_RECEIVED)
  })

  it('is one whose batch was undone', async () => {
    // #given
    const { id, batch } = await aiExpects(await personAdds())
    await ledger.undo(PERSON, batch)

    // #then
    await unchanged(() => aiSends(id), NOT_EXPECTED)
    await unchanged(() => personSends(id), NOT_EXPECTED)
  })

  it('is one whose batch was undone while its only change was kept', async () => {
    // #given
    const { id: added, batch } = await aiAdds()
    const { id } = await aiExpects(added, { options: { batch } })
    await onLaptop(() => editOnLaptop(added, { amount: 700 }))
    expect(await ledger.undo(PERSON, batch)).toMatchObject({ undone: 0, stopped_waiting: 1 })

    // #then
    await unchanged(() => personSends(id), NOT_EXPECTED)
  })

  it('is one that arrived before its batch was undone', async () => {
    // #given
    const { id, batch } = await aiExpects(await personAdds())
    await aiSends(id)
    await ledger.undo(PERSON, batch)

    // #then
    await unchanged(() => personSends(id), NOT_EXPECTED)
  })

  it('is one asked for over 30 days ago, whether the daily job ran or not', async () => {
    // #given
    const { id } = await aiExpects(await personAdds())
    daysLater(EXPECTED_DAYS + 1)

    // #then
    await unchanged(() => personSends(id), NOT_EXPECTED)
    await eraseOldExpected(d1, new Date())
    await unchanged(() => personSends(id), NOT_EXPECTED)
  })

  it('is one that doesn’t fit in the storage, and still waits', async () => {
    // #given
    const { id, batch } = await aiExpects(await personAdds())
    ledger = ledgerWith(storage, { RECEIPT_STORAGE_MB: '0' })

    // #then
    await unchanged(() => aiSends(id), {
      status: 'refused',
      file: { status: 413, body: expect.objectContaining({ code: 'storage_full' }) },
    })
    expect(await batchOf(batch)).toMatchObject({ waiting_receipts: 1 })
  })
})

it('accepts a file on the 29th day', async () => {
  // #given
  const { id } = await aiExpects(await personAdds())
  daysLater(EXPECTED_DAYS - 1)

  // #then
  expect(await personSends(id)).toMatchObject({ status: 'attached' })
})

describe('access', () => {
  const ENDED = { name: 'EditingEndedError' }

  it('is needed by an AI, but not by the person', async () => {
    // #given
    const expense = await personAdds()
    const { id } = await aiExpects(expense)
    await disconnect(d1, PERSON.id, CONNECTION, new Date())
    const before = await everythingSaved()

    // #then
    await expect(aiSends(id)).rejects.toMatchObject(ENDED)
    expect([await everythingSaved(), r2.objects.size]).toEqual([before, 0])
    expect(await personSends(id)).toMatchObject({ status: 'attached' })
    expect(await receiptsOnPhone(expense)).toEqual([id])
  })

  it('is checked before the row, so an AI without it learns nothing', async () => {
    // #given
    await disconnect(d1, PERSON.id, CONNECTION, new Date())

    // #then
    await expect(aiSends('unknown')).rejects.toMatchObject(ENDED)
  })

  it('that ends just before the save stops it, and the person can still send the file', async () => {
    // #given
    const expense = await personAdds()
    const { id, batch } = await aiExpects(expense)
    beforeSave = async () => {
      await disconnect(d1, PERSON.id, CONNECTION, new Date())
    }

    // #then
    await expect(aiSends(id)).rejects.toMatchObject(ENDED)
    expect(await receiptsOnPhone(expense)).toEqual([])
    expect(await batchOf(batch)).toMatchObject({ changes: 0, waiting_receipts: 1 })
    expect(await personSends(id, PDF)).toMatchObject({ status: 'attached' })
    expect(storedFile(id)).toEqual(PDF.bytes)
  })

  it('of one connection is enough for a file that another one asked for last', async () => {
    // #given
    const expense = await personAdds()
    const first = await aiExpects(expense)
    await connect('connection-b')
    const second = await aiExpects(expense, { by: 'connection-b' })
    expect(second.id).toBe(first.id)

    // #when
    await aiSends(first.id)

    // #then
    expect(await batchOf(first.batch)).toMatchObject({ changes: 0 })
    expect(await batchOf(second.batch)).toMatchObject({ changes: 1, waiting_receipts: 0 })
  })
})

describe('a failure', () => {
  it('while saving leaves the row waiting, and another file then replaces the first', async () => {
    // #given
    const expense = await personAdds()
    const { id, batch } = await aiExpects(expense)
    const repair = await failSaves()

    // #then
    await expect(aiSends(id)).rejects.toThrow('Something went wrong')
    expect(await receiptsOnPhone(expense)).toEqual([])
    expect(await batchOf(batch)).toMatchObject({ changes: 0, waiting_receipts: 1 })

    await repair()
    expect(await aiSends(id, PDF)).toMatchObject({ status: 'attached' })
    expect(storedFile(id)).toEqual(PDF.bytes)
    expect(await onPhone(id)).toMatchObject({ content_type: 'application/pdf' })
    expect(await rowsOf('receipt_files')).toMatchObject([
      { id, content_type: 'application/pdf', byte_size: PDF.bytes.byteLength, deleted_at: null },
    ])
    await everywhere()
  })

  it('while storing the file saves nothing, and sending it again finishes it', async () => {
    // #given
    const expense = await personAdds()
    const { id, batch } = await aiExpects(expense)
    r2.failNextPut()

    // #then
    await expect(aiSends(id)).rejects.toThrow('Something went wrong')
    expect(await receiptsOnPhone(expense)).toEqual([])
    expect(await batchOf(batch)).toMatchObject({ changes: 0, waiting_receipts: 1 })
    expect(await aiSends(id)).toMatchObject({ status: 'attached' })
  })

  it('leaves a file that an undo then marks as deleted', async () => {
    // #given
    const { id, batch } = await aiExpects(await personAdds())
    const repair = await failSaves()
    await expect(aiSends(id)).rejects.toThrow()
    await repair()

    // #when
    await ledger.undo(PERSON, batch)

    // #then
    expect(await rowsOf('receipt_files')).toMatchObject([{ id, deleted_at: expect.any(String) }])
  })

  it('is reported after devices kept syncing, and the file can be sent again', async () => {
    // #given
    const { id } = await aiExpects(await personAdds())
    beforeSave = async () => {
      await personAdds()
    }

    // #then
    await expect(aiSends(id)).rejects.toMatchObject({
      name: 'InvalidEditError',
      message: 'Devices are syncing right now, so nothing was saved. Try again in a minute.',
    })
    beforeSave = async () => {}
    expect(await aiSends(id)).toMatchObject({ status: 'attached' })
  })
})

it('keeps the file when the daily job erases the row just before the save', async () => {
  // #given
  const expense = await personAdds()
  const { id } = await aiExpects(expense)
  beforeSave = () => eraseOldExpected(d1, new Date(Date.now() + (EXPECTED_DAYS + 1) * DAY_MS))

  // #when
  await personSends(id)

  // #then
  expect(await receiptsOnPhone(expense)).toEqual([id])
  expect(await rowsOf('receipt_files')).toMatchObject([{ id, deleted_at: null }])
})

describe('another file for the same expense', () => {
  const OTHER_SHOP = { ...DETAILS, vendor: 'Other Shop', total: '9.00' }

  it('replaces the first, so that its link never saves that file with the new details', async () => {
    // #given
    const expense = await personAdds()
    const first = await aiExpects(expense, { file_name: 'a.jpg', ...DETAILS })
    const options = { batch: first.batch }
    const second = await aiExpects(expense, { file_name: 'b.pdf', ...OTHER_SHOP, options })

    // #then
    expect(await aiSends(first.id)).toEqual(NOT_EXPECTED)
    expect(await personSends(first.id)).toEqual(NOT_EXPECTED)
    expect(await rowsOf('receipt_files')).toEqual([])
    expect(await aiSends(second.id, PDF)).toMatchObject({ status: 'attached' })
    expect(await onPhone(second.id)).toMatchObject({ vendor: 'Other Shop', total: 900 })
  })

  it('can be asked for as extra after that, and both arrive', async () => {
    // #given
    const expense = await personAdds()
    const { batch } = await aiExpects(expense, { file_name: 'a.jpg' })
    const second = await aiExpects(expense, { file_name: 'b.pdf', options: { batch } })
    const first = await aiExpects(expense, { file_name: 'a.jpg', extra: true, options: { batch } })

    // #when
    await aiSends(first.id)
    await aiSends(second.id, PDF)

    // #then
    expect((await receiptsOnPhone(expense)).sort()).toEqual([first.id, second.id].sort())
  })

  it('leaves the link of a file whose details were corrected', async () => {
    // #given
    const expense = await personAdds()
    const { id, batch } = await aiExpects(expense, DETAILS)
    await aiExpects(expense, { ...OTHER_SHOP, options: { batch } })

    // #then
    expect(await aiSends(id)).toMatchObject({ status: 'attached' })
    expect(await onPhone(id)).toMatchObject({ vendor: 'Other Shop', total: 900 })
  })
})

describe('the files a batch waits for', () => {
  const waiting = async (batch: string) => (await ledger.waitingReceipts(PERSON, batch))?.waiting

  it('are listed with their expense as it is now, the oldest first and deleted ones last', async () => {
    // #given
    const deleted = await personAdds({ date: '2026-10-01' })
    const late = await personAdds({ date: '2026-10-20', description: 'Lunch' })
    const early = await personAdds({ date: '2026-10-02' })
    const { batch } = await aiExpects(deleted, { file_name: 'gone.jpg' })
    const options = { batch }
    const forLate = await aiExpects(late, { options, file_name: 'lunch.jpg' })
    const forEarly = await aiExpects(early, { options, ...DETAILS })
    const extra = await aiExpects(early, { options, file_name: 'back.jpg', extra: true })
    await personDeletes(deleted)
    await personAttaches('receipt-1', early)
    await onLaptop(() => editOnLaptop(early, { amount: 700, description: 'Tea' }))

    // #when
    const result = await ledger.waitingReceipts(PERSON, batch)

    // #then
    const tea = {
      id: early,
      date: '2026-10-02',
      amount: '7.00',
      currency: 'USD',
      description: 'Tea',
      category: place.category,
      receipts: 1,
    }
    const noDetails = { vendor: null, date: null, total: null, currency: null }
    expect(result).toEqual({
      batch: await batchOf(batch),
      waiting: [
        { id: forEarly.id, file_name: 'cafe.jpg', extra: false, ...DETAILS, expense: tea },
        { id: extra.id, file_name: 'back.jpg', extra: true, ...noDetails, expense: tea },
        {
          id: forLate.id,
          file_name: 'lunch.jpg',
          extra: false,
          ...noDetails,
          expense: {
            ...tea,
            id: late,
            date: '2026-10-20',
            amount: '4.50',
            description: 'Lunch',
            receipts: 0,
          },
        },
        {
          id: expect.any(String),
          file_name: 'gone.jpg',
          extra: false,
          ...noDetails,
          expense: null,
        },
      ],
    })
  })

  it('leave out what arrived and what is over 30 days old', async () => {
    // #given
    const { id, batch } = await aiExpects(await personAdds())
    await aiExpects(await personAdds(), { options: { batch } })
    await personSends(id)
    expect(await waiting(batch)).toHaveLength(1)

    // #then
    daysLater(EXPECTED_DAYS + 1)
    expect(await waiting(batch)).toEqual([])
  })

  it('are none once the batch is undone', async () => {
    // #given
    const { batch } = await aiExpects(await personAdds())
    await ledger.undo(PERSON, batch)

    // #then
    expect(await ledger.waitingReceipts(PERSON, batch)).toEqual({
      batch: expect.objectContaining({ undone_at: expect.any(String) }),
      waiting: [],
    })
  })

  it('are looked for in an unknown batch without making a copy', async () => {
    // #given
    const unused = createStorage()

    // #then
    expect(await ledgerWith(unused).waitingReceipts(PERSON, 'unknown')).toBeNull()
    expect(unused.sql.exec('SELECT name FROM sqlite_master').toArray()).toEqual([])
  })

  it('can’t be seen for an unknown batch or another person’s', async () => {
    // #given
    const { batch } = await aiExpects(await personAdds())
    await firstDevice(d1, OTHER)
    const theirs = ledgerWith(createStorage())

    // #then
    expect(await ledger.waitingReceipts(PERSON, 'unknown')).toBeNull()
    expect(await theirs.waitingReceipts(OTHER, batch)).toBeNull()
  })
})

describe('undoing a batch with a received file', () => {
  const NONE_KEPT = { kept: [], receipts_erased: 0, later_charges: 0, stopped_waiting: 0 }
  const removed = { deleted_at: expect.any(String) }

  async function expenseWithReceipt(): Promise<{ expense: string; id: string; batch: string }> {
    const expense = await personAdds()
    const { id, batch } = await aiExpects(expense, DETAILS)
    await personSends(id)
    await nextMoment()
    return { expense, id, batch }
  }

  const keptReceipt = (id: string, name = 'Corner Cafe'): object => ({
    ...NONE_KEPT,
    undone: 0,
    kept: [{ type: 'receipt', id, name, reason: 'It was changed later' }],
  })

  const undoneValues = async (): Promise<unknown[]> =>
    (await rowsOf('ai_batch_changes')).map((row) => row.undone)

  const personChanges = (id: string, change: Parameters<typeof changeReceipt>[3]) =>
    onLaptop(() => changeReceipt(laptop.db, PERSON.id, id, change))

  it('removes the receipt and its file, and leaves the expense', async () => {
    // #given
    const { expense, id, batch } = await expenseWithReceipt()

    // #then
    expect(await ledger.undo(PERSON, batch)).toEqual({ ...NONE_KEPT, undone: 1 })
    expect(await onPhone(id)).toMatchObject(removed)
    expect(await rowsOf('receipt_files')).toMatchObject([{ id, ...removed }])
    expect((await ledger.search(PERSON, {})).expenses).toMatchObject([{ id: expense }])
    expect(await undoneValues()).toEqual([1])
    await everywhere()
  })

  it('also removes an added expense, when the file arrived days later', async () => {
    // #given
    const { id: added, batch } = await aiAdds()
    const { id } = await aiExpects(added, { options: { batch } })
    daysLater(3)
    await personSends(id)

    // #then
    expect(await ledger.undo(PERSON, batch)).toEqual({ ...NONE_KEPT, undone: 2 })
    expect((await ledger.search(PERSON, {})).expenses).toEqual([])
    expect(await onPhone(id)).toMatchObject(removed)
    await everywhere()
  })

  it('has nothing to do for a receipt that the person removed', async () => {
    // #given
    const { id, batch } = await expenseWithReceipt()
    await personChanges(id, { deleted_at: new Date().toISOString() })

    // #then
    expect(await ledger.undo(PERSON, batch)).toEqual({ ...NONE_KEPT, undone: 1 })
    expect(await undoneValues()).toEqual([2])
  })

  it('keeps a receipt that the batch removed and the person brought back, also the second time', async () => {
    // #given
    const { expense, id, batch } = await expenseWithReceipt()
    const [{ version }] = (await ledger.search(PERSON, {})).expenses
    const item = { receipt_id: id, expense_id: expense, version }
    await ledger.removeReceipt(PERSON, CONNECTION, item, { batch })
    await personChanges(id, { deleted_at: null })

    // #then
    expect(await ledger.undo(PERSON, batch)).toEqual(keptReceipt(id))
    expect(await ledger.undo(PERSON, batch)).toEqual(keptReceipt(id))
    expect(await onPhone(id)).toMatchObject({ expense_key: expense, deleted_at: null })
    expect(await undoneValues()).toEqual([0, 0])
    await everywhere()
  })

  describe('that also deleted the expense, which the person brought back', () => {
    // Like an edit on a device that was offline, which logs the whole row.
    const personBringsBack = (id: string): Promise<unknown> =>
      onLaptop(async () => {
        await laptop.db.execute('UPDATE expenses SET deleted_at = NULL WHERE id = ?', [id])
        await editOnLaptop(id, { amount: 450 })
      })

    async function aiDeletes(id: string, batch: string): Promise<void> {
      const { expenses } = await ledger.search(PERSON, {})
      const { version } = expenses.find((expense) => expense.id === id)!
      await ledger.deleteExpenses(PERSON, CONNECTION, [{ id, version }], { batch })
      await nextMoment()
    }

    it('keeps the receipt when the person brought that back too, however often it is undone', async () => {
      // #given
      const { expense, id, batch } = await expenseWithReceipt()
      await aiDeletes(expense, batch)
      await personBringsBack(expense)
      await personChanges(id, { deleted_at: null })

      // #then
      for (const undone of [1, 0, 0]) {
        expect(await ledger.undo(PERSON, batch)).toEqual({ ...keptReceipt(id), undone })
      }
      expect(await onPhone(id)).toMatchObject({ expense_key: expense, deleted_at: null })
      expect(await undoneValues()).toEqual([0, 2])
      await everywhere()
    })

    it('doesn’t bring the expense back when the person deleted it after the first undo', async () => {
      // #given
      const { expense, id, batch } = await expenseWithReceipt()
      await aiDeletes(expense, batch)
      await personBringsBack(expense)
      await personChanges(id, { deleted_at: null })
      await ledger.undo(PERSON, batch)
      await personDeletes(expense)

      // #then
      expect(await ledger.undo(PERSON, batch)).toEqual({ ...NONE_KEPT, undone: 1 })
      expect((await ledger.search(PERSON, {})).expenses).toEqual([])
      expect(await onPhone(id)).toMatchObject(removed)
      await everywhere()
    })

    it('doesn’t bring another receipt back when the person removed it after the first undo', async () => {
      // #given
      const { expense, id, batch } = await expenseWithReceipt()
      await personAttaches('receipt-1', expense)
      await aiDeletes(expense, batch)
      await personBringsBack(expense)
      await personChanges(id, { deleted_at: null })
      await personChanges('receipt-1', { deleted_at: null })
      await ledger.undo(PERSON, batch)
      await personChanges('receipt-1', { deleted_at: new Date().toISOString() })

      // #then
      expect(await ledger.undo(PERSON, batch)).toEqual(keptReceipt(id))
      expect(await onPhone('receipt-1')).toMatchObject(removed)
      await everywhere()
    })

    it('lets an earlier batch that edited the expense be undone afterwards', async () => {
      // #given
      const expense = await personAdds({ description: 'Coffee' })
      const [{ version }] = (await ledger.search(PERSON, {})).expenses
      const item = { id: expense, version, description: 'Tea' }
      const edit = await ledger.updateExpenses(PERSON, CONNECTION, [item], SUMMARY)
      const { id, batch } = await aiExpects(expense, DETAILS)
      await personSends(id)
      await aiDeletes(expense, batch)
      await personBringsBack(expense)
      await personChanges(id, { deleted_at: null })
      await ledger.undo(PERSON, batch)

      // #then
      expect(await ledger.undo(PERSON, edit.batch!)).toEqual({ ...NONE_KEPT, undone: 1 })
      expect((await ledger.search(PERSON, {})).expenses).toMatchObject([
        { description: 'Coffee', receipts: [id] },
      ])
      await everywhere()
    })

    it('keeps it also after an undo that put back another receipt or the expense', async () => {
      // #given
      const { expense, id, batch } = await expenseWithReceipt()
      await personAttaches('receipt-1', expense)
      await aiDeletes(expense, batch)
      await personBringsBack(expense)
      await personChanges(id, { deleted_at: null })
      const other = await expenseWithReceipt()
      await aiDeletes(other.expense, other.batch)
      await personChanges(other.id, { deleted_at: null })

      // #then
      for (const undone of [1, 0, 0]) {
        expect(await ledger.undo(PERSON, batch)).toEqual({ ...keptReceipt(id), undone })
        expect(await ledger.undo(PERSON, other.batch)).toEqual({ ...keptReceipt(other.id), undone })
      }
      expect(await onPhone('receipt-1')).toMatchObject({ deleted_at: null })
      expect((await ledger.search(PERSON, {})).expenses).toHaveLength(2)
      await everywhere()
    })

    it('keeps the receipt when the expense went for good with its category', async () => {
      // #given
      const { expense, id, batch } = await expenseWithReceipt()
      await aiDeletes(expense, batch)
      await syncDevice(d1, phone)
      await onLaptop(() => deleteGroup(laptop.db, PERSON.id, 'categories', place.categoryId))
      await changeReceipt(phone.db, PERSON.id, id, { deleted_at: null })
      await syncDevice(d1, phone)

      // #then
      const gone = {
        type: 'expense',
        id: expense,
        name: 'Coffee at Corner Cafe',
        reason: 'It can’t be restored, because its category or panel was deleted',
      }
      for (const _ of [1, 2, 3]) {
        const { undone, kept } = await ledger.undo(PERSON, batch)
        expect([undone, kept]).toEqual([
          0,
          [gone, { type: 'receipt', id, name: 'Corner Cafe', reason: 'It was changed later' }],
        ])
      }
      expect(await onPhone(id)).toMatchObject({ expense_key: expense, deleted_at: null })
    })

    it('keeps an added expense, and its added receipt stays removed', async () => {
      // #given
      const { id: added, batch } = await aiAdds()
      const { id } = await aiExpects(added, { options: { batch } })
      await personSends(id)
      await nextMoment()
      await aiDeletes(added, batch)
      await personBringsBack(added)

      // #then
      const kept = [{ type: 'expense', id: added, name: 'expense', reason: 'It was changed later' }]
      expect(await ledger.undo(PERSON, batch)).toEqual({ ...NONE_KEPT, undone: 1, kept })
      expect(await ledger.undo(PERSON, batch)).toEqual({ ...NONE_KEPT, undone: 0, kept })
      expect((await ledger.search(PERSON, {})).expenses).toMatchObject([{ id: added }])
      expect(await onPhone(id)).toMatchObject(removed)
      await everywhere()
    })
  })

  describe('that also added the expense', () => {
    async function addedWithReceipt(): Promise<{ added: string; id: string; batch: string }> {
      const { id: added, batch } = await aiAdds()
      const { id } = await aiExpects(added, { options: { batch }, ...DETAILS })
      await personSends(id)
      await nextMoment()
      return { added, id, batch }
    }

    const versionOf = async (id: string): Promise<string> =>
      (await ledger.search(PERSON, {})).expenses.find((expense) => expense.id === id)!.version

    const personReviews = (id: string): Promise<unknown> =>
      onLaptop(async () =>
        saveExpenseReview(laptop.db, PERSON.id, await live(id), { planned_uses: 10 }),
      )

    const receiptStays = (id: string): object => ({
      type: 'receipt',
      id,
      name: 'Corner Cafe',
      reason: 'Its expense was kept',
    })

    const expenseStays = (id: string, reason = 'It was changed later'): object => ({
      type: 'expense',
      id,
      name: 'expense',
      reason,
    })

    it('keeps the receipt with an expense that the person changed, however often it is undone', async () => {
      // #given
      const { added, id, batch } = await addedWithReceipt()
      await onLaptop(() => editOnLaptop(added, { amount: 500 }))

      // #then
      const kept = [receiptStays(id), expenseStays(added)]
      for (const _ of [1, 2, 3]) {
        expect(await ledger.undo(PERSON, batch)).toEqual({ ...NONE_KEPT, undone: 0, kept })
      }
      expect(await onPhone(id)).toMatchObject({ expense_key: added, deleted_at: null })
      expect(await rowsOf('receipt_files')).toMatchObject([{ id, deleted_at: null }])
      expect(await undoneValues()).toEqual([0, 0])
      await everywhere()
    })

    it('keeps it with an expense that the person reviewed', async () => {
      // #given
      const { added, id, batch } = await addedWithReceipt()
      await personReviews(added)

      // #then
      expect(await ledger.undo(PERSON, batch)).toEqual({
        ...NONE_KEPT,
        undone: 0,
        kept: [receiptStays(id), expenseStays(added, 'It has a review')],
      })
      expect(await onPhone(id)).toMatchObject({ deleted_at: null })
    })

    it('keeps it with an expense that a later batch changed, until that is undone', async () => {
      // #given
      const { added, id, batch } = await addedWithReceipt()
      const item = { id: added, version: await versionOf(added), amount: '7' }
      const edit = await ledger.updateExpenses(PERSON, CONNECTION, [item], SUMMARY)

      // #then
      const kept = [receiptStays(id), expenseStays(added)]
      expect(await ledger.undo(PERSON, batch)).toEqual({ ...NONE_KEPT, undone: 0, kept })
      await ledger.undo(PERSON, edit.batch!)
      expect(await ledger.undo(PERSON, batch)).toEqual({ ...NONE_KEPT, undone: 2 })
      expect(await onPhone(id)).toMatchObject(removed)
      await everywhere()
    })

    it('has nothing left to do once the person deleted the kept expense', async () => {
      // #given
      const { added, id, batch } = await addedWithReceipt()
      await onLaptop(() => editOnLaptop(added, { amount: 500 }))
      await ledger.undo(PERSON, batch)
      await personDeletes(added)

      // #then
      expect(await ledger.undo(PERSON, batch)).toEqual({ ...NONE_KEPT, undone: 2 })
      expect(await undoneValues()).toEqual([2, 2])
      expect(await onPhone(id)).toMatchObject(removed)
      await everywhere()
    })

    it('keeps it as it is when the batch corrected it and moved it there', async () => {
      // #given
      const expense = await personAdds({ date: '2026-09-05' })
      const { id: added, batch } = await aiAdds()
      const { id } = await aiExpects(expense, { options: { batch }, ...DETAILS })
      await personSends(id)
      const move = { receipt_id: id, expense_id: added, from_expense_id: expense, total: '7' }
      const version = await versionOf(added)
      await ledger.linkReceipt(PERSON, CONNECTION, { ...move, version }, { batch })
      await nextMoment()
      await onLaptop(() => editOnLaptop(added, { amount: 700 }))

      // #then
      const kept = [receiptStays(id), expenseStays(added)]
      expect(await ledger.undo(PERSON, batch)).toEqual({ ...NONE_KEPT, undone: 0, kept })
      expect(await onPhone(id)).toMatchObject({ expense_key: added, total: 700, deleted_at: null })
      await everywhere()
    })

    it('undoes the rest of the batch', async () => {
      // #given
      const { added, id, batch } = await addedWithReceipt()
      const expense = await personAdds()
      const other = await aiExpects(expense, { options: { batch } })
      await personSends(other.id)
      await nextMoment()
      await onLaptop(() => editOnLaptop(added, { amount: 500 }))

      // #then
      const kept = [receiptStays(id), expenseStays(added)]
      expect(await ledger.undo(PERSON, batch)).toEqual({ ...NONE_KEPT, undone: 1, kept })
      expect(await onPhone(other.id)).toMatchObject(removed)
      expect(await onPhone(id)).toMatchObject({ deleted_at: null })
      const files = await rowsOf('receipt_files')
      expect(files.filter((file) => file.deleted_at === null)).toMatchObject([{ id }])
      await everywhere()
    })

    it('puts a receipt that it only linked back in the tray', async () => {
      // #given
      const { id: added, batch } = await aiAdds()
      await personAttaches('receipt-1', added)
      await personChanges('receipt-1', { expense_key: null })
      const item = { receipt_id: 'receipt-1', expense_id: added, version: await versionOf(added) }
      await ledger.linkReceipt(PERSON, CONNECTION, item, { batch })
      await nextMoment()
      await onLaptop(() => editOnLaptop(added, { amount: 500 }))

      // #then
      const kept = [expenseStays(added)]
      expect(await ledger.undo(PERSON, batch)).toEqual({ ...NONE_KEPT, undone: 1, kept })
      expect(await onPhone('receipt-1')).toMatchObject({ expense_key: null, deleted_at: null })
      await everywhere()
    })

    it('keeps it with a reviewed expense that also has a receipt of the person', async () => {
      // #given
      const { added, id, batch } = await addedWithReceipt()
      await personAttaches('receipt-1', added)
      await personReviews(added)

      // #then
      const kept = [receiptStays(id), expenseStays(added)]
      expect(await ledger.undo(PERSON, batch)).toMatchObject({ undone: 0, kept })
      expect(await receiptsOnPhone(added)).toEqual(expect.arrayContaining([id, 'receipt-1']))
    })

    it('says that a receipt was changed when the person changed it too', async () => {
      // #given
      const { added, id, batch } = await addedWithReceipt()
      await personChanges(id, { total: 500 })
      await onLaptop(() => editOnLaptop(added, { amount: 500 }))

      // #then
      const [receipt] = (await ledger.undo(PERSON, batch)).kept
      expect(receipt).toEqual({ ...receiptStays(id), reason: 'It was changed later' })
    })

    it('removes its receipt from an expense that was there before', async () => {
      // #given
      const { expense, id, batch } = await expenseWithReceipt()
      const item = { id: expense, version: await versionOf(expense), amount: '7' }
      await ledger.updateExpenses(PERSON, CONNECTION, [item], { batch })
      await nextMoment()
      await onLaptop(() => editOnLaptop(expense, { amount: 500 }))

      // #then
      const kept = [{ ...expenseStays(expense), name: 'Coffee at Corner Cafe' }]
      expect(await ledger.undo(PERSON, batch)).toEqual({ ...NONE_KEPT, undone: 1, kept })
      expect(await onPhone(id)).toMatchObject(removed)
    })

    it('removes its receipt when only the person’s own receipt keeps the expense', async () => {
      // #given
      const { added, id, batch } = await addedWithReceipt()
      await personAttaches('receipt-1', added)

      // #then
      const kept = [expenseStays(added)]
      expect(await ledger.undo(PERSON, batch)).toEqual({ ...NONE_KEPT, undone: 1, kept })
      expect(await onPhone(id)).toMatchObject(removed)
      expect(await onPhone('receipt-1')).toMatchObject({ expense_key: added, deleted_at: null })
      await everywhere()
    })
  })

  it.each<[string, Parameters<typeof changeReceipt>[3], string]>([
    ['in the tray', { expense_key: null }, 'Corner Cafe'],
    ['on another expense', { expense_key: 'another' }, 'Corner Cafe'],
    ['with another vendor', { vendor: 'Corner Bakery' }, 'Corner Bakery'],
    ['with no vendor', { vendor: null }, 'receipt'],
    ['with another date', { receipt_date: '2026-10-06' }, 'Corner Cafe'],
    ['with another total', { total: 500 }, 'Corner Cafe'],
    ['with another currency', { currency: 'EUR' }, 'Corner Cafe'],
  ])('keeps a receipt that is now %s', async (_name, change, name) => {
    // #given
    const { id, batch } = await expenseWithReceipt()
    await personChanges(id, change)

    // #then
    expect(await ledger.undo(PERSON, batch)).toEqual(keptReceipt(id, name))
    expect(await onPhone(id)).toMatchObject({ ...change, deleted_at: null })
    expect(await undoneValues()).toEqual([0])
  })

  it('removes it also after a scan of it failed', async () => {
    // #given
    const expense = await personAdds()
    const { id, batch } = await aiExpects(expense)
    await personSends(id)
    await personChanges(id, { scan_status: 'failed' })

    // #then
    expect(await ledger.undo(PERSON, batch)).toEqual({ ...NONE_KEPT, undone: 1 })
  })

  it('removes a receipt that went to the tray, unless the person linked it', async () => {
    // #given
    const first = await personAdds()
    const second = await personAdds()
    const tray = await aiExpects(first)
    const linked = await aiExpects(second)
    await personDeletes(first)
    await personDeletes(second)
    await personSends(tray.id)
    await personSends(linked.id)
    await personChanges(linked.id, { expense_key: await personAdds() })

    // #then
    expect(await ledger.undo(PERSON, tray.batch)).toEqual({ ...NONE_KEPT, undone: 1 })
    expect(await onPhone(tray.id)).toMatchObject(removed)
    expect(await ledger.undo(PERSON, linked.batch)).toEqual(keptReceipt(linked.id, 'receipt'))
  })

  it('takes back a deletion of the expense in the same batch, and then the receipt', async () => {
    // #given
    const { expense, id, batch } = await expenseWithReceipt()
    const [{ version }] = (await ledger.search(PERSON, {})).expenses
    await ledger.deleteExpenses(PERSON, CONNECTION, [{ id: expense, version }], { batch })

    // #then
    expect(await ledger.undo(PERSON, batch)).toEqual({ ...NONE_KEPT, undone: 2 })
    expect((await ledger.search(PERSON, {})).expenses).toMatchObject([
      { id: expense, receipts: [] },
    ])
    expect(await onPhone(id)).toMatchObject(removed)
    await everywhere()
  })

  it('leaves the file of an earlier batch alone when a later edit of the expense is undone', async () => {
    // #given
    const expense = await personAdds()
    const { id, batch } = await aiExpects(expense)
    const [{ version }] = (await ledger.search(PERSON, {})).expenses
    const edit = await ledger.updateExpenses(
      PERSON,
      CONNECTION,
      [{ id: expense, version, amount: '7' }],
      SUMMARY,
    )
    await personSends(id)

    // #then
    expect(await ledger.undo(PERSON, edit.batch!)).toEqual({ ...NONE_KEPT, undone: 1 })
    expect((await ledger.search(PERSON, {})).expenses).toMatchObject([
      { amount: '4.50', receipts: [id] },
    ])
    expect(await batchOf(batch)).toMatchObject({ not_undone: 1 })
    await everywhere()
  })

  it('keeps an added expense that has the receipt of another batch', async () => {
    // #given
    const { id: added, batch } = await aiAdds()
    const later = await aiExpects(added)
    await personSends(later.id)

    // #then
    expect(await ledger.undo(PERSON, batch)).toMatchObject({
      undone: 0,
      kept: [{ type: 'expense', reason: 'It was changed later' }],
    })
    expect(await ledger.undo(PERSON, later.batch)).toMatchObject({ undone: 1 })
    expect(await ledger.undo(PERSON, batch)).toMatchObject({ undone: 1, kept: [] })
  })
})

it('waits for a new file after an undo removed the first', async () => {
  // #given
  const expense = await personAdds()
  const first = await aiExpects(expense)
  await aiSends(first.id)
  await ledger.undo(PERSON, first.batch)

  // #when
  const again = await aiExpects(expense)

  // #then
  expect(again.id).not.toBe(first.id)
  expect(await aiSends(again.id)).toMatchObject({ status: 'attached' })
  expect(await receiptsOnPhone(expense)).toEqual([again.id])
})
