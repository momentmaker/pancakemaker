import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getEditableExpense, removeExpense } from '@pancakemaker/ledger/expense-actions'
import { changeReceipt, createReceipt } from '@pancakemaker/ledger/receipts'
import { generateRecurringExpenses } from '@pancakemaker/ledger/recurring-generator'
import { saveNewExpense } from '@pancakemaker/ledger/save-expense'
import { createTestD1 } from '../test-d1.js'
import { AiLedger } from './ai-ledger.js'
import { getBatch, savedToday, type BatchView } from './batches.js'
import {
  addConnection,
  disconnect,
  MAX_CHANGES_PER_DAY,
  MAX_ENTRIES_PER_DAY,
} from './connections.js'
import type { EditOptions } from './edits.js'
import type { Person } from './ledger-copy.js'
import { MAX_EXPECTED, type ExpectResult, type ReceiptToExpect } from './plan-expected.js'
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

beforeEach(async () => {
  d1 = createTestD1().db
  beforeSave = async () => {}
  own = await account(PERSON, CONNECTION)
})

afterEach(() => {
  vi.useRealTimers()
})

async function account(person: Person, connection: string): Promise<Account> {
  const device = await firstDevice(d1, person)
  const storage = createStorage()
  const ledger = new AiLedger(
    { storage } as unknown as DurableObjectState,
    { DB: watched(d1, { beforeSave: () => beforeSave() }) } as ConstructorParameters<
      typeof AiLedger
    >[1],
  )
  await connect(connection, person)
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

const connect = (id: string, person: Person): Promise<void> =>
  addConnection(d1, {
    id,
    userId: person.id,
    clientId: `client-of-${id}`,
    clientName: 'Example AI',
    redirectHost: 'ai.example.com',
    access: 'edit',
    now: new Date(),
  })

const daysLater = (days: number): void => {
  const now = new Date(Date.now() + days * 24 * 60 * 60 * 1000)
  vi.useFakeTimers({ toFake: ['Date'], now })
}

const expectFiles = (
  items: ReceiptToExpect[],
  options = SUMMARY,
  { ledger, person, connection } = own,
): Promise<ExpectResult> => ledger.expectReceipts(person, connection, items, options)

async function onDevice<T>(work: () => Promise<T>, { device } = own): Promise<T> {
  await syncDevice(d1, device)
  const result = await work()
  await syncDevice(d1, device)
  await nextMoment()
  return result
}

const personAdds = (from = own): Promise<string> =>
  onDevice(async () => {
    const { id } = await saveNewExpense(from.device.db, from.person.id, {
      panelId: from.place.panelId,
      categoryId: from.place.categoryId,
      amount: 450,
      currency: 'USD',
      date: '2026-10-05',
      description: 'Coffee at Corner Cafe',
    })
    return id
  }, from)

const personDeletes = (id: string): Promise<unknown> =>
  onDevice(async () => {
    const { db } = own.device
    await removeExpense(db, PERSON.id, (await getEditableExpense(db, PERSON.id, id))!)
  })

const personAttaches = (receipt: string, expenseKey: string): Promise<unknown> =>
  onDevice(() =>
    createReceipt(own.device.db, PERSON.id, {
      id: receipt,
      expenseKey,
      contentType: 'image/jpeg',
      byteSize: 100,
    }),
  )

const personRemovesReceipt = (receipt: string): Promise<unknown> =>
  onDevice(() =>
    changeReceipt(own.device.db, PERSON.id, receipt, { deleted_at: new Date().toISOString() }),
  )

async function aiAdds(externalId: string, to = own): Promise<string> {
  const { changes } = await to.ledger.addExpenses(
    to.person,
    to.connection,
    [
      {
        date: '2026-10-05',
        amount: '4.50',
        currency: 'USD',
        category_id: to.place.categoryId,
        external_id: externalId,
        allow_duplicate: true,
      },
    ],
    SUMMARY,
  )
  await nextMoment()
  return changes[0].id!
}

/** The file of a row arrives and becomes a receipt of the expense. */
async function receive(id: string, expenseKey: string): Promise<void> {
  await personAttaches(id, expenseKey)
  await d1
    .prepare('UPDATE ai_expected_receipts SET received_at = ? WHERE id = ?')
    .bind(new Date().toISOString(), id)
    .run()
}

type Row = Record<string, unknown>

const rowsOf = async (table: string): Promise<Row[]> =>
  (await d1.prepare(`SELECT * FROM ${table} ORDER BY rowid`).bind().all<Row>()).results

const rows = (): Promise<Row[]> => rowsOf('ai_expected_receipts')

const names = async (): Promise<unknown[]> => (await rows()).map((row) => row.file_name)

const everythingSaved = (): Promise<unknown[]> =>
  Promise.all(
    ['sync_log', 'ai_batches', 'ai_batch_changes', 'ai_usage', 'ai_expected_receipts'].map(rowsOf),
  )

const batchOf = async (id: string | null): Promise<BatchView | null> =>
  getBatch(d1, PERSON.id, id!, new Date())

const problem = (message: string, item = 0): object => ({
  status: 'nothing_saved',
  batch: null,
  receipts: [],
  skipped: [],
  problems: [{ item, message }],
})

const UNKNOWN = 'No expense has this ID. It may have been deleted. Use search_expenses to find it'
const HAS_RECEIPT = 'This expense already has a receipt. Set extra if this is another one'

describe('expecting a receipt', () => {
  it('saves what the AI said about the file, in a batch, without a log entry', async () => {
    // #given
    const expense = await personAdds()
    const log = await rowsOf('sync_log')

    // #when
    const result = await expectFiles([
      {
        expense_id: expense,
        file_name: 'cafe.jpg',
        vendor: ' Corner Cafe ',
        date: '2026-10-05',
        total: '4.50',
        currency: 'usd',
      },
    ])

    // #then
    const [row] = await rows()
    expect(result).toEqual({
      status: 'saved',
      batch: expect.any(String),
      receipts: [{ item: 0, id: row.id, expense_id: expense, file_name: 'cafe.jpg' }],
      skipped: [],
      problems: [],
    })
    expect(row).toEqual({
      id: expect.any(String),
      user_id: PERSON.id,
      batch_id: result.batch,
      expense_key: expense,
      file_name: 'cafe.jpg',
      vendor: 'Corner Cafe',
      receipt_date: '2026-10-05',
      total: 450,
      currency: 'USD',
      is_extra: 0,
      created_at: expect.any(String),
      received_at: null,
    })
    expect(await batchOf(result.batch)).toMatchObject({
      summary: SUMMARY.summary,
      app: 'Example AI',
      changes: 0,
      waiting_receipts: 1,
    })
    expect(await rowsOf('sync_log')).toEqual(log)
  })

  it.each([
    ['photos/october/cafe.jpg', 'cafe.jpg'],
    ['C:\\Photos\\cafe.jpg', 'cafe.jpg'],
    ['./café №1.jpg ', 'café №1.jpg'],
    ['a'.repeat(255), 'a'.repeat(255)],
  ])('keeps the name of %j without its folders', async (file_name, kept) => {
    // #given
    const expense_id = await personAdds()

    // #when
    const { receipts } = await expectFiles([{ expense_id, file_name }])

    // #then
    expect([receipts[0].file_name, await names()]).toEqual([kept, [kept]])
  })

  it('takes a total of 0 and a vendor of 200 characters', async () => {
    // #given
    const expense_id = await personAdds()
    const details = { vendor: 'v'.repeat(200), total: '0', currency: 'EUR' }

    // #when
    await expectFiles([{ expense_id, file_name: 'a.jpg', ...details }])

    // #then
    expect(await rows()).toMatchObject([{ ...details, total: 0 }])
  })

  const TOTAL_PROBLEM =
    'total must be 0 or more, in digits without commas, with a point before any decimals and at most two of them, like 12 or 12.50'

  it.each<[Partial<ReceiptToExpect>, string]>([
    [{ file_name: 'photos/' }, 'file_name must have 1 to 255 characters'],
    [{ file_name: 'a'.repeat(256) }, 'file_name must have 1 to 255 characters'],
    [{ vendor: 'v'.repeat(201) }, 'vendor can have at most 200 characters'],
    [{ date: '2026-02-30' }, 'date must be a date like 2026-01-31'],
    [{ total: '-1', currency: 'USD' }, TOTAL_PROBLEM],
    [{ total: '1,250', currency: 'USD' }, TOTAL_PROBLEM],
    [{ total: '12' }, 'total needs a currency'],
    [{ total: '12', currency: 'dollars' }, 'currency must be a code like USD'],
    [{ expense_id: undefined }, 'Give either expense_id or external_id'],
    [{ external_id: 'example-bank-1' }, 'Give either expense_id or external_id'],
    [{ expense_id: 'unknown' }, UNKNOWN],
    [
      { expense_id: undefined, external_id: 'example-bank-1' },
      'No expense was added with this external_id, or it was deleted. Use expense_id for other expenses',
    ],
    [{ expense_id: undefined, external_id: ' ' }, 'external_id must have 1 to 200 characters'],
  ])('refuses %j', async (input, message) => {
    // #given
    const item = { expense_id: await personAdds(), file_name: 'a.jpg', ...input }
    const before = await everythingSaved()

    // #then
    expect(await expectFiles([item])).toEqual(problem(message))
    expect(await everythingSaved()).toEqual(before)
  })

  it('lists every problem and saves nothing when one of three items is wrong', async () => {
    // #given
    const [first, second] = [await personAdds(), await personAdds()]
    const before = await everythingSaved()

    // #when
    const result = await expectFiles([
      { expense_id: first, file_name: 'a.jpg' },
      { expense_id: 'unknown', file_name: '', date: 'today' },
      { expense_id: second, file_name: 'b.jpg' },
    ])

    // #then
    expect([result.status, result.receipts]).toEqual(['nothing_saved', []])
    expect(result.problems.map(({ item }) => item)).toEqual([1, 1, 1])
    expect(await everythingSaved()).toEqual(before)
  })

  it.each([0, MAX_EXPECTED + 1])('refuses %i items', async (length) => {
    // #given
    const items = Array.from({ length }, () => ({ expense_id: 'a', file_name: 'a.jpg' }))

    // #then
    await expect(expectFiles(items)).rejects.toMatchObject({
      name: 'InvalidEditError',
      message: 'A call takes 1 to 50 items',
    })
  })

  it('takes 50 files', async () => {
    // #given
    const expense_id = await personAdds()
    const items = Array.from({ length: MAX_EXPECTED }, (_, index) => ({
      expense_id,
      file_name: `${index}.jpg`,
      extra: true,
    }))

    // #then
    expect((await expectFiles(items)).receipts).toHaveLength(50)
    expect(await rows()).toHaveLength(50)
  })
})

describe('the expense', () => {
  it('can be named by the external_id it was added with', async () => {
    // #given
    const id = await aiAdds('example-bank-1')

    // #when
    const { receipts } = await expectFiles([
      { external_id: ' example-bank-1 ', file_name: 'a.jpg' },
    ])

    // #then
    expect(receipts).toMatchObject([{ expense_id: id }])
    expect(await rows()).toMatchObject([{ expense_key: id }])
  })

  it('stays apart from that of another person with the same external_id', async () => {
    // #given
    const other = await account(OTHER, 'connection-b')
    const ids = [await aiAdds('example-bank-1'), await aiAdds('example-bank-1', other)]
    const item = { external_id: 'example-bank-1', file_name: 'a.jpg' }

    // #when
    await expectFiles([item])
    await expectFiles([item], SUMMARY, other)

    // #then
    expect((await rows()).map((row) => [row.user_id, row.expense_key])).toEqual([
      [PERSON.id, ids[0]],
      [OTHER.id, ids[1]],
    ])
  })

  it('is unknown once it’s deleted', async () => {
    // #given
    const expense_id = await personAdds()
    await personDeletes(expense_id)

    // #then
    expect(await expectFiles([{ expense_id, file_name: 'a.jpg' }])).toEqual(problem(UNKNOWN))
  })

  it('is unknown when it belongs to another person', async () => {
    // #given
    const expense_id = await personAdds(await account(OTHER, 'connection-b'))

    // #then
    expect(await expectFiles([{ expense_id, file_name: 'a.jpg' }])).toEqual(problem(UNKNOWN))
  })

  it('is found by its series and date when it’s a charge of a series', async () => {
    // #given
    const { db } = own.device
    const series = await onDevice(async () => {
      const { id } = await saveNewExpense(db, PERSON.id, {
        panelId: own.place.monthlyPanelId,
        categoryId: own.place.categoryId,
        amount: 900,
        currency: 'USD',
        date: '2026-08-05',
        isRecurring: true,
        recurrenceType: 'monthly',
        recurrenceDay: 5,
      })
      await generateRecurringExpenses(db, '2026-10-20')
      return id
    })
    const { expenses } = await own.ledger.search(PERSON, { from: '2026-09-05', to: '2026-09-05' })

    // #when
    await expectFiles([{ expense_id: expenses[0].id, file_name: 'a.jpg' }])

    // #then
    expect(await rows()).toMatchObject([{ expense_key: `${series}:2026-09-05` }])
  })
})

describe('asking again', () => {
  let expense_id: string

  beforeEach(async () => {
    expense_id = await personAdds()
  })

  it('with the same name keeps the row and moves it to this batch with the new details', async () => {
    // #given
    const first = await expectFiles([{ expense_id, file_name: 'a.jpg', vendor: 'Corner Cafe' }])
    daysLater(29)

    // #when
    const second = await expectFiles([{ expense_id, file_name: 'a.jpg', date: '2026-10-05' }])

    // #then
    expect(second.receipts).toEqual(first.receipts)
    expect(await rows()).toMatchObject([
      {
        batch_id: second.batch,
        vendor: null,
        receipt_date: '2026-10-05',
        created_at: new Date().toISOString(),
      },
    ])
  })

  it('without extra, with another name, replaces the row and says so', async () => {
    // #given
    const first = await expectFiles([{ expense_id, file_name: 'a.jpg', vendor: 'Corner Cafe' }])
    daysLater(29)

    // #when
    const second = await expectFiles([{ expense_id, file_name: 'b.jpg', date: '2026-10-05' }])

    // #then
    expect(second.batch).not.toBe(first.batch)
    const [{ id }] = second.receipts
    expect(id).not.toBe(first.receipts[0].id)
    expect(second.receipts).toEqual([
      { item: 0, id, expense_id, file_name: 'b.jpg', replaces: 'a.jpg' },
    ])
    expect(await rows()).toMatchObject([
      {
        id,
        batch_id: second.batch,
        file_name: 'b.jpg',
        vendor: null,
        receipt_date: '2026-10-05',
        created_at: new Date().toISOString(),
      },
    ])
    expect(await batchOf(first.batch)).toMatchObject({ waiting_receipts: 0, can_undo: false })
    expect(await batchOf(second.batch)).toMatchObject({ waiting_receipts: 1 })
  })

  it('erases the file of a replaced row that never became a receipt', async () => {
    // #given
    const { receipts } = await expectFiles([{ expense_id, file_name: 'a.jpg' }])
    await d1
      .prepare(
        `INSERT INTO receipt_files (id, user_id, content_type, byte_size, created_at)
         VALUES (?, ?, 'image/jpeg', 8, '2026-01-01T00:00:00.000Z')`,
      )
      .bind(receipts[0].id, PERSON.id)
      .run()

    // #when
    await expectFiles([{ expense_id, file_name: 'b.jpg' }])

    // #then
    expect(await rowsOf('receipt_files')).toMatchObject([{ deleted_at: expect.any(String) }])
  })

  it('with extra updates the row of the same name, in any case, and adds another name', async () => {
    // #given
    const first = await expectFiles([{ expense_id, file_name: 'a.jpg' }])

    // #when
    const { receipts } = await expectFiles([
      { expense_id, file_name: 'A.JPG', extra: true },
      { expense_id, file_name: 'b.jpg', extra: true },
    ])

    // #then
    expect(receipts[0].id).toBe(first.receipts[0].id)
    expect(await names()).toEqual(['A.JPG', 'b.jpg'])
  })

  it('takes the two ways to write an accent for the same name', async () => {
    // #given
    const [composed, decomposed] = ['café.jpg'.normalize('NFC'), 'café.jpg'.normalize('NFD')]
    const first = await expectFiles([{ expense_id, file_name: composed }])

    // #when
    const second = await expectFiles([{ expense_id, file_name: decomposed, extra: true }])

    // #then
    expect(second.receipts[0].id).toBe(first.receipts[0].id)
    expect(await names()).toEqual([decomposed])
  })

  describe('without extra, for an expense that waits for several files', () => {
    beforeEach(() =>
      expectFiles([
        { expense_id, file_name: 'main.jpg' },
        { expense_id, file_name: 'back.jpg', extra: true },
      ]),
    )

    it('updates the one with this name', async () => {
      // #when
      await expectFiles([{ expense_id, file_name: 'Back.jpg', vendor: 'Corner Cafe' }])

      // #then
      expect(await rows()).toMatchObject([
        { file_name: 'main.jpg', vendor: null, is_extra: 0 },
        { file_name: 'Back.jpg', vendor: 'Corner Cafe', is_extra: 1 },
      ])
    })

    it('or else the one that isn’t an extra', async () => {
      // #when
      await expectFiles([{ expense_id, file_name: 'front.jpg' }])

      // #then
      expect(await names()).toEqual(['back.jpg', 'front.jpg'])
    })

    it('or else adds a row', async () => {
      // #given
      await d1.prepare('DELETE FROM ai_expected_receipts WHERE is_extra = 0').bind().run()

      // #when
      await expectFiles([{ expense_id, file_name: 'front.jpg' }])

      // #then
      expect(await names()).toEqual(['back.jpg', 'front.jpg'])
    })
  })

  it('in one call sees what an earlier item changed', async () => {
    // #given
    await expectFiles([{ expense_id, file_name: 'a.jpg' }])

    // #when
    await expectFiles([
      { expense_id, file_name: 'b.jpg' },
      { expense_id, file_name: 'a.jpg', extra: true },
    ])

    // #then
    expect(await names()).toEqual(['b.jpg', 'a.jpg'])
  })

  it('adds the row again when the daily job erased it meanwhile', async () => {
    // #given
    const first = await expectFiles([{ expense_id, file_name: 'a.jpg' }])
    beforeSave = async () => {
      await d1.prepare('DELETE FROM ai_expected_receipts').bind().run()
    }

    // #when
    const second = await expectFiles([{ expense_id, file_name: 'a.jpg' }])

    // #then
    expect(second.receipts).toEqual(first.receipts)
    expect(await rows()).toMatchObject([{ id: first.receipts[0].id, batch_id: second.batch }])
  })

  it('leaves the rows of another person alone', async () => {
    // #given
    const other = await account(OTHER, 'connection-b')
    await expectFiles([{ expense_id: await personAdds(other), file_name: 'a.jpg' }], SUMMARY, other)
    await d1.prepare('UPDATE ai_expected_receipts SET expense_key = ?').bind(expense_id).run()
    const [theirs] = await rows()

    // #when
    await expectFiles([{ expense_id, file_name: 'a.jpg' }])

    // #then
    expect((await rows())[0]).toEqual(theirs)
    expect(await rows()).toHaveLength(2)
  })
})

describe('an expense that has a receipt', () => {
  let expense_id: string
  const file = (overrides: Partial<ReceiptToExpect> = {}): ReceiptToExpect => ({
    expense_id,
    file_name: 'a.jpg',
    ...overrides,
  })

  beforeEach(async () => {
    expense_id = await personAdds()
  })

  it('is a problem without extra', async () => {
    // #given
    await personAttaches('receipt-1', expense_id)

    // #then
    expect(await expectFiles([file()])).toEqual(problem(HAS_RECEIPT))
    expect((await expectFiles([file({ extra: true })])).status).toBe('saved')
  })

  describe('from an earlier request', () => {
    let id: string

    beforeEach(async () => {
      const { receipts } = await expectFiles([file()])
      id = receipts[0].id!
      await receive(id, expense_id)
    })

    it.each([false, true])('is skipped with the same file name, extra: %s', async (extra) => {
      // #given
      const before = await everythingSaved()

      // #then
      expect(await expectFiles([file({ file_name: 'A.jpg', extra })])).toEqual({
        status: 'nothing_saved',
        batch: null,
        receipts: [],
        skipped: [{ item: 0, id, reason: 'already_received' }],
        problems: [],
      })
      expect(await everythingSaved()).toEqual(before)
    })

    it('doesn’t stop the other items when it’s skipped', async () => {
      // #given
      const other = await personAdds()

      // #when
      const result = await expectFiles([file(), { expense_id: other, file_name: 'b.jpg' }])

      // #then
      expect(result).toMatchObject({
        status: 'saved',
        receipts: [{ item: 1, expense_id: other }],
        skipped: [{ item: 0, id }],
      })
    })

    it('is a problem with another file name', async () => {
      expect(await expectFiles([file({ file_name: 'b.jpg' })])).toEqual(problem(HAS_RECEIPT))
    })

    it('gives a new link for another file that still waits, unless the person attached one', async () => {
      // #given
      const other = await personAdds()
      await personRemovesReceipt(id)
      const call = [
        file({ file_name: 'main.jpg' }),
        file({ file_name: 'back.jpg', extra: true }),
        { expense_id: other, file_name: 'b.jpg' },
      ]
      const first = await expectFiles(call)
      const [main, back, third] = first.receipts
      await receive(back.id!, expense_id)

      // #then
      expect(await expectFiles(call)).toMatchObject({
        status: 'saved',
        receipts: [main, third],
        skipped: [{ item: 1, id: back.id }],
        problems: [],
      })
      expect(await expectFiles([file({ file_name: 'front.jpg' })])).toEqual(problem(HAS_RECEIPT))

      // #when
      await personAttaches('receipt-1', expense_id)

      // #then
      expect((await expectFiles(call)).problems).toEqual([{ item: 0, message: HAS_RECEIPT }])
    })

    it('waits for a file again after the receipt was removed', async () => {
      // #given
      await personRemovesReceipt(id)

      // #when
      const { status, receipts } = await expectFiles([file()])

      // #then
      expect(status).toBe('saved')
      expect(receipts[0].id).not.toBe(id)
      expect(await rows()).toHaveLength(2)
    })
  })
})

describe('the same expense twice in one call', () => {
  const REPEATED =
    'This expense is in the call more than once. Set extra on all of its items but one'
  const REPEATED_FILE =
    'This expense and file_name are in the call more than once. Give each file once. If two ' +
    'different files have the same name, give one of them another name, such as image-2.jpg, and extra'

  it.each<[string, [string, boolean][], string | null]>([
    [
      'neither is an extra',
      [
        ['a.jpg', false],
        ['b.jpg', false],
      ],
      REPEATED,
    ],
    [
      'the second is an extra',
      [
        ['a.jpg', false],
        ['b.jpg', true],
      ],
      null,
    ],
    [
      'the first is an extra',
      [
        ['a.jpg', true],
        ['b.jpg', false],
      ],
      null,
    ],
    [
      'the names are the same',
      [
        ['a.jpg', false],
        ['A.jpg', true],
      ],
      REPEATED_FILE,
    ],
  ])('when %s', async (_name, files, message) => {
    // #given
    const expense_id = await aiAdds('example-bank-1')
    const [first, second] = files.map(([file_name, extra]) => ({ file_name, extra }))

    // #when
    const result = await expectFiles([
      { expense_id, ...first },
      { external_id: 'example-bank-1', ...second },
    ])

    // #then
    if (message) expect(result).toEqual(problem(message, 1))
    else expect(await rows()).toHaveLength(2)
  })
})

describe('a preview', () => {
  it('shows what would be saved, with IDs only for what waits already, and saves nothing', async () => {
    // #given
    const [first, second, third] = [await personAdds(), await personAdds(), await personAdds()]
    await expectFiles([{ expense_id: first, file_name: 'a.jpg' }])
    await expectFiles([{ expense_id: third, file_name: 'd.jpg' }])
    const [, waiting] = await rows()
    const before = await everythingSaved()

    // #when
    const result = await expectFiles(
      [
        { expense_id: first, file_name: 'b.jpg' },
        { expense_id: second, file_name: 'c.jpg' },
        { expense_id: third, file_name: 'd.jpg' },
      ],
      { preview: true },
    )

    // #then
    expect(result).toEqual({
      status: 'preview',
      batch: null,
      receipts: [
        { item: 0, id: null, expense_id: first, file_name: 'b.jpg', replaces: 'a.jpg' },
        { item: 1, id: null, expense_id: second, file_name: 'c.jpg' },
        { item: 2, id: waiting.id, expense_id: third, file_name: 'd.jpg' },
      ],
      skipped: [],
      problems: [],
    })
    expect(await everythingSaved()).toEqual(before)
  })
})

describe('the limits', () => {
  let ids: string[]
  const file = (index: number): ReceiptToExpect => ({
    expense_id: ids[index],
    file_name: `${index}.jpg`,
  })
  const entriesOf = async (batch: string | null): Promise<unknown> =>
    (await rowsOf('ai_batches')).find((row) => row.id === batch)?.entries
  const today = () => savedToday(d1, PERSON.id, new Date())

  beforeEach(async () => {
    ids = [await personAdds(), await personAdds(), await personAdds()]
  })

  it('count a new row as one change and one log entry, and an updated one not again', async () => {
    // #when
    const { batch } = await expectFiles([file(0), file(1)])
    await expectFiles([file(0), file(2)], { batch: batch! })

    // #then
    expect([await today(), await entriesOf(batch)]).toEqual([{ changes: 3, entries: 3 }, 3])
  })

  it('count a row that moves for its new batch, but not again for the day', async () => {
    // #given
    await expectFiles([file(0)])

    // #when
    const { batch } = await expectFiles([file(0), file(1)])

    // #then
    expect([await today(), await entriesOf(batch)]).toEqual([{ changes: 2, entries: 2 }, 2])
  })

  it('count a replaced row like an updated one', async () => {
    // #given
    const other = { ...file(0), file_name: 'other.jpg' }
    const first = await expectFiles([file(0)])

    // #when
    await expectFiles([other], { batch: first.batch! })
    const second = await expectFiles([file(0)])

    // #then
    expect(await today()).toEqual({ changes: 1, entries: 1 })
    expect([await entriesOf(first.batch), await entriesOf(second.batch)]).toEqual([1, 1])
  })

  it.each([false, true])('of a batch hold with what it waits for, preview: %s', async (preview) => {
    // #given
    const { batch } = await expectFiles([file(0)])
    await d1
      .prepare(
        `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 998)
         INSERT INTO ai_batch_changes (batch_id, table_name, record_id)
         SELECT ?, 'categories', 'category-' || i FROM n`,
      )
      .bind(batch)
      .run()
    const before = await everythingSaved()
    const options = { batch: batch!, preview }

    // #then
    await expect(expectFiles([file(1), file(2)], options)).rejects.toMatchObject({
      name: 'InvalidEditError',
      message:
        'This batch would hold more than 1,000 changes. Nothing was saved. Start a new one with a summary.',
    })
    expect(await everythingSaved()).toEqual(before)
    expect((await expectFiles([file(0), file(1)], options)).problems).toEqual([])
  })

  it('of the log entries of a batch hold too', async () => {
    // #given
    const { batch } = await expectFiles([file(0)])
    await d1.prepare('UPDATE ai_batches SET entries = 4999').bind().run()

    // #then
    await expect(expectFiles([file(1), file(2)], { batch: batch! })).rejects.toThrow(
      'This batch would hold more than 5,000 log entries. Nothing was saved.',
    )
    expect((await expectFiles([file(1)], { batch: batch! })).status).toBe('saved')
  })

  it.each([
    ['changes', MAX_CHANGES_PER_DAY, 'Today’s limit of 2,000 changes would be passed.'],
    ['entries', MAX_ENTRIES_PER_DAY, 'Today’s limit of 10,000 log entries would be passed.'],
  ])('of a day hold for %s, but leave asking again for new links', async (column, most, text) => {
    // #given
    await expectFiles([file(0)])
    await d1.prepare(`UPDATE ai_usage SET ${column} = ?`).bind(most).run()

    // #then
    await expect(expectFiles([file(1)])).rejects.toThrow(text)
    expect((await expectFiles([file(0)])).status).toBe('saved')
  })
})

describe('the batch', () => {
  let expense_id: string

  beforeEach(async () => {
    expense_id = await personAdds()
  })

  it('needs a summary to start', async () => {
    await expect(expectFiles([{ expense_id, file_name: 'a.jpg' }], {})).rejects.toThrow(
      'A new batch needs a summary of 1 to 200 characters',
    )
  })

  it.each(['another connection', 'another person'])(
    'can’t be one that %s started',
    async (owner) => {
      // #given
      await connect('connection-2', PERSON)
      const other =
        owner === 'another person'
          ? await account(OTHER, 'connection-b')
          : { ...own, connection: 'connection-2' }
      const theirs = await expectFiles(
        [{ expense_id: await personAdds(other), file_name: 'a.jpg' }],
        SUMMARY,
        other,
      )
      const before = await everythingSaved()

      // #then
      await expect(
        expectFiles([{ expense_id, file_name: 'b.jpg' }], { batch: theirs.batch! }),
      ).rejects.toThrow('This batch can’t be continued.')
      expect(await everythingSaved()).toEqual(before)
    },
  )
})

describe('saving', () => {
  let item: ReceiptToExpect
  const ENDED = { name: 'EditingEndedError' }

  beforeEach(async () => {
    item = { expense_id: await personAdds(), file_name: 'a.jpg' }
  })

  it('is refused for a connection of another person', async () => {
    // #given
    await account(OTHER, 'connection-b')

    // #then
    await expect(
      expectFiles([item], SUMMARY, { ...own, connection: 'connection-b' }),
    ).rejects.toMatchObject(ENDED)
    expect(await rows()).toEqual([])
  })

  it.each<[string, () => Promise<unknown>]>([
    ['disconnected', () => disconnect(d1, PERSON.id, CONNECTION, new Date())],
    ['read-only', () => d1.prepare("UPDATE ai_connections SET access = 'read'").bind().run()],
  ])('stops once the connection is %s, before and during the save', async (_name, end) => {
    // #given
    const before = await everythingSaved()
    beforeSave = async () => void (await end())

    // #then
    await expect(expectFiles([item])).rejects.toMatchObject(ENDED)
    await expect(expectFiles([item])).rejects.toMatchObject(ENDED)
    await expect(expectFiles([item], { preview: true })).rejects.toMatchObject(ENDED)
    expect(await everythingSaved()).toEqual(before)
  })

  it('starts again when a device deleted the expense meanwhile', async () => {
    // #given
    let saves = 0
    beforeSave = async () => {
      saves += 1
      if (saves === 1) await personDeletes(item.expense_id!)
    }

    // #then
    expect(await expectFiles([item])).toEqual(problem(UNKNOWN))
    expect([saves, await rows()]).toEqual([1, []])
  })

  it('leaves nothing when the batch was undone meanwhile', async () => {
    // #given
    const { batch } = await expectFiles([item])
    await d1.prepare('DELETE FROM ai_expected_receipts').bind().run()
    let before: unknown
    beforeSave = async () => {
      await d1.prepare("UPDATE ai_batches SET undone_at = '2026-10-05'").bind().run()
      before = await everythingSaved()
    }

    // #then
    await expect(expectFiles([item], { batch: batch! })).rejects.toThrow('Something went wrong')
    expect(await everythingSaved()).toEqual(before)
  })

  it('changes nothing on any device', async () => {
    // #given
    const phone = await anotherDevice(d1, PERSON)

    // #when
    await expectFiles([item])

    // #then
    await expectSameRows(d1, PERSON, [own.device, phone], own)
  })
})
