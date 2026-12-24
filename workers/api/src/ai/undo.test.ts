import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  changeRecurrenceDay,
  editExpense,
  getEditableExpense,
  removeExpense,
  removeRecurringSeries,
  type ExpenseEdit,
} from '@pancakemaker/ledger/expense-actions'
import { logSeriesEnd } from '@pancakemaker/ledger/expense-log'
import { saveExpenseReview } from '@pancakemaker/ledger/expense-reviews'
import { deleteGroup, type GroupTable } from '@pancakemaker/ledger/group-deletes'
import type { DatabaseRow } from '@pancakemaker/ledger/interface'
import { tagExpense } from '@pancakemaker/ledger/lenses'
import { changePanel } from '@pancakemaker/ledger/panel-changes'
import {
  createCategory,
  createPanel,
  logSyncEntry,
  updateCategory,
  updateExpense,
} from '@pancakemaker/ledger/queries'
import {
  changeReceipt,
  createReceipt,
  getUnlinkedReceipts,
  type ReceiptChange,
} from '@pancakemaker/ledger/receipts'
import { generateRecurringExpenses } from '@pancakemaker/ledger/recurring-generator'
import { saveNewExpense } from '@pancakemaker/ledger/save-expense'
import { createTestD1 } from '../test-d1.js'
import { AiLedger } from './ai-ledger.js'
import { getBatch, savedToday, UNDO_DAYS } from './batches.js'
import { addConnection } from './connections.js'
import type { EditOptions, EditResult, ExpenseChange, NewExpense } from './edits.js'
import type { ReceiptLink } from './plan-receipts.js'
import type { RecurringChange } from './plan-recurring.js'
import {
  anotherDevice,
  applyingEveryEntry,
  firstDevice,
  nextMoment,
  syncDevice,
  testPerson,
  type TestDevice,
} from './test-device.js'
import { createStorage, expectSameRows, watched, type TestStorage } from './test-ledger.js'

const PERSON = testPerson('a')
const CONNECTION = 'connection-a'
const SUMMARY: EditOptions = { summary: 'Tidy October' }
const HOUR_MS = 60 * 60 * 1000

let d1: D1Database
let laptop: TestDevice
let phone: TestDevice
let storage: TestStorage
let ledger: AiLedger
let beforeSave: () => Promise<void>
let place: { routeId: string; categoryId: string; panelId: string; monthlyPanelId: string }

beforeEach(async () => {
  d1 = createTestD1().db
  laptop = await firstDevice(d1, PERSON)
  phone = await anotherDevice(d1, PERSON)
  beforeSave = async () => {}
  storage = createStorage()
  ledger = new AiLedger(
    { storage } as unknown as DurableObjectState,
    { DB: watched(d1, { beforeSave: () => beforeSave() }) } as ConstructorParameters<
      typeof AiLedger
    >[1],
  )
  await connect(CONNECTION)
  ;[place] = await laptop.db.query<typeof place>(
    `SELECT r.id AS routeId, c.id AS categoryId, p.id AS panelId,
            (SELECT id FROM panels WHERE route_id = r.id AND recurrence_type = 'monthly')
              AS monthlyPanelId
     FROM routes r JOIN categories c ON c.route_id = r.id
     JOIN panels p ON p.route_id = r.id AND p.is_default = 1
     WHERE r.type = 'personal' ORDER BY c.sort_order LIMIT 1`,
  )
})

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

afterEach(() => {
  vi.useRealTimers()
})

const hoursLater = (hours: number): void => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(Date.now() + hours * HOUR_MS) })
}
const daysLater = (days: number): void => hoursLater(days * 24)

const coffee = (overrides: Partial<NewExpense> = {}): NewExpense => ({
  date: '2026-10-05',
  amount: '4.50',
  currency: 'USD',
  category_id: place.categoryId,
  description: 'Coffee at Corner Cafe',
  tags: ['work'],
  allow_duplicate: true,
  ...overrides,
})

const savedBatch = async (edit: Promise<EditResult>): Promise<{ batch: string; id: string }> => {
  const { status, batch, changes, problems } = await edit
  expect([status, problems]).toEqual(['saved', []])
  await nextMoment()
  return { batch: batch!, id: changes[0].id! }
}

const aiAdds = (
  item: NewExpense = coffee(),
  options = SUMMARY,
): Promise<{ batch: string; id: string }> =>
  savedBatch(ledger.addExpenses(PERSON, CONNECTION, [item], options))

async function versionOf(id: string): Promise<string> {
  const { expenses } = await ledger.search(PERSON, { limit: 100 })
  return expenses.find((expense) => expense.id === id)!.version
}

async function aiChanges(
  id: string,
  values: Omit<ExpenseChange, 'id' | 'version'>,
  options = SUMMARY,
): Promise<{ batch: string }> {
  const item = { id, version: await versionOf(id), ...values }
  return savedBatch(ledger.updateExpenses(PERSON, CONNECTION, [item], options))
}

async function aiDeletes(id: string, options = SUMMARY): Promise<{ batch: string }> {
  const item = { id, version: await versionOf(id) }
  return savedBatch(ledger.deleteExpenses(PERSON, CONNECTION, [item], options))
}

async function aiChangesSeries(
  id: string,
  values: Omit<RecurringChange, 'id' | 'version'>,
  options = SUMMARY,
): Promise<{ batch: string }> {
  const item = { id, version: await versionOf(id), ...values }
  return savedBatch(ledger.updateRecurring(PERSON, CONNECTION, [item], options))
}

const aiAddsCategory = (options = SUMMARY): Promise<{ batch: string; id: string }> =>
  savedBatch(
    ledger.createCategory(PERSON, CONNECTION, { route: 'personal', name: 'Cafes' }, options),
  )

async function onLaptop<T>(work: () => Promise<T>): Promise<T> {
  await syncDevice(d1, laptop)
  const result = await work()
  await syncDevice(d1, laptop)
  await nextMoment()
  return result
}

// Give an expense that goes for good with its category or panel no tags: a device that applies
// both at once has no expense left to put them on.
const personAdds = (
  overrides: Partial<Parameters<typeof saveNewExpense>[2]> = {},
  tags = ['sport'],
): Promise<string> =>
  onLaptop(async () => {
    const { id } = await saveNewExpense(laptop.db, PERSON.id, {
      panelId: place.panelId,
      categoryId: place.categoryId,
      amount: 9900,
      currency: 'USD',
      date: '2026-10-04',
      description: 'Shoes',
      ...overrides,
    })
    await tagExpense(laptop.db, PERSON.id, id, tags)
    return id
  })

const personEdits = (id: string, values: Partial<ExpenseEdit>): Promise<unknown> =>
  onLaptop(() => editOn(laptop, id, values))

async function editOn({ db }: TestDevice, id: string, values: Partial<ExpenseEdit>): Promise<void> {
  const live = (await getEditableExpense(db, PERSON.id, id))!
  await editExpense(db, PERSON.id, live, {
    amount: live.amount,
    date: live.date,
    description: live.description ?? '',
    panelId: live.panel_id,
    categoryId: live.category_id,
    ...values,
  })
}

const personDeletes = (id: string): Promise<unknown> =>
  onLaptop(async () =>
    removeExpense(laptop.db, PERSON.id, (await getEditableExpense(laptop.db, PERSON.id, id))!),
  )

// The phone was offline while the AI deleted the expense, and an edit logs the whole row.
async function phoneBringsBack(id: string, values: Partial<ExpenseEdit>): Promise<void> {
  await editOn(phone, id, values)
  await syncDevice(d1, phone)
  await nextMoment()
}

const personAddsGroup = (table: GroupTable): Promise<string> =>
  onLaptop(async () => {
    const group =
      table === 'panels'
        ? await createPanel(laptop.db, place.routeId, 'Wallet', 'USD', 9)
        : await createCategory(laptop.db, place.routeId, 'Sport', '#38bdf8', 20)
    await logSyncEntry(laptop.db, PERSON.id, table, group.id, 'create', { ...group })
    return group.id
  })

const personDeletesGroup = (
  table: GroupTable,
  id: string,
  target: string | null = null,
): Promise<void> => onLaptop(() => deleteGroup(laptop.db, PERSON.id, table, id, target))

async function attachOn(
  device: TestDevice,
  receipt: string,
  expense: string | null,
): Promise<void> {
  await createReceipt(device.db, PERSON.id, {
    id: receipt,
    expenseKey: expense,
    contentType: 'image/jpeg',
    byteSize: 100,
  })
  await d1
    .prepare(
      `INSERT INTO receipt_files (id, user_id, content_type, byte_size, created_at)
       VALUES (?, ?, 'image/jpeg', 100, '2026-10-05T10:00:00.000Z')`,
    )
    .bind(receipt, PERSON.id)
    .run()
  await syncDevice(d1, device)
  await nextMoment()
}

const personAttaches = (receipt: string, expense: string | null): Promise<unknown> =>
  onLaptop(() => attachOn(laptop, receipt, expense))

const personChangesReceipt = (id: string, change: ReceiptChange): Promise<unknown> =>
  onLaptop(() => changeReceipt(laptop.db, PERSON.id, id, change))

const personRemovesReceipt = (id: string): Promise<unknown> =>
  personChangesReceipt(id, { deleted_at: new Date().toISOString() })

async function aiLinks(
  receipt_id: string,
  expense_id: string,
  { options = SUMMARY, ...values }: Partial<ReceiptLink> & { options?: EditOptions } = {},
): Promise<{ batch: string }> {
  const item = { receipt_id, expense_id, version: await versionOf(expense_id), ...values }
  return savedBatch(ledger.linkReceipt(PERSON, CONNECTION, item, options))
}

async function aiRemovesReceipt(
  receipt_id: string,
  expense_id: string,
  options = SUMMARY,
): Promise<{ batch: string }> {
  const item = { receipt_id, expense_id, version: await versionOf(expense_id) }
  return savedBatch(ledger.removeReceipt(PERSON, CONNECTION, item, options))
}

/** The key of its expense, 'tray' or 'removed', as another device has it. */
async function placeOnPhone(id: string): Promise<string> {
  await syncDevice(d1, phone)
  const [row] = await phone.db.query<{ expense_key: string | null; deleted_at: string | null }>(
    'SELECT expense_key, deleted_at FROM receipts WHERE id = ?',
    [id],
  )
  return row.deleted_at === null ? (row.expense_key ?? 'tray') : 'removed'
}

async function onPhone(id: string): Promise<DatabaseRow | undefined> {
  await syncDevice(d1, phone)
  const [row] = await phone.db.query(
    `SELECT e.date, e.amount, e.description, e.category_id, e.panel_id,
            e.deleted_at IS NOT NULL AS deleted,
            (SELECT GROUP_CONCAT(name) FROM (
               SELECT t.name FROM expense_tags et JOIN tags t ON t.id = et.tag_id
               WHERE et.expense_id = e.id ORDER BY t.name)) AS tags,
            (SELECT GROUP_CONCAT(id) FROM (
               SELECT id FROM receipts WHERE expense_key = e.id AND deleted_at IS NULL
               ORDER BY id)) AS receipts
     FROM expenses e WHERE e.id = ?`,
    [id],
  )
  return row
}

const categoryOnPhone = async (id: string): Promise<DatabaseRow[]> => {
  await syncDevice(d1, phone)
  return phone.db.query('SELECT name FROM categories WHERE id = ?', [id])
}

const erasedAt = async (receipt: string): Promise<unknown> =>
  (
    await d1
      .prepare('SELECT deleted_at FROM receipt_files WHERE id = ?')
      .bind(receipt)
      .first<{ deleted_at: string | null }>()
  )?.deleted_at

const everywhere = (): Promise<void> =>
  expectSameRows(d1, PERSON, [laptop, phone], { ledger, storage })

const undoneValues = async (batch: string): Promise<unknown[]> =>
  (
    await d1
      .prepare('SELECT undone FROM ai_batch_changes WHERE batch_id = ? ORDER BY id')
      .bind(batch)
      .all<{ undone: number }>()
  ).results.map((row) => row.undone)

async function everythingSaved(): Promise<unknown[]> {
  const tables = [
    'sync_log',
    'ai_batches',
    'ai_batch_changes',
    'ai_usage',
    'receipt_files',
    'ai_expected_receipts',
  ]
  return Promise.all(
    tables.map(async (table) => (await d1.prepare(`SELECT * FROM ${table}`).bind().all()).results),
  )
}

const ALL_UNDONE = {
  undone: 1,
  kept: [],
  receipts_erased: 0,
  later_charges: 0,
  stopped_waiting: 0,
}

const keeps = (name: string, reason: string, type = 'expense'): object => ({
  undone: 0,
  kept: [{ type, id: expect.any(String), name, reason }],
  receipts_erased: 0,
  later_charges: 0,
  stopped_waiting: 0,
})

describe('undoing a batch that added an expense and deleted it again', () => {
  it('keeps the expense when the person brought it back, also the second time', async () => {
    // #given
    const { batch, id } = await aiAdds()
    await syncDevice(d1, phone)
    await aiDeletes(id, { batch })
    await phoneBringsBack(id, {})

    // #then
    const kept = keeps('Coffee at Corner Cafe', 'It was changed later')
    expect(await ledger.undo(PERSON, batch)).toEqual(kept)
    expect(await ledger.undo(PERSON, batch)).toEqual(kept)
    expect(await onPhone(id)).toMatchObject({ deleted: 0 })
    await everywhere()
  })
})

describe('undoing a batch that waits for receipt files', () => {
  const aiExpects = async (
    expense: string,
    options = SUMMARY,
  ): Promise<{ batch: string; receipt: string }> => {
    const item = { expense_id: expense, file_name: `${expense}.jpg` }
    const { batch, receipts } = await ledger.expectReceipts(PERSON, CONNECTION, [item], options)
    return { batch: batch!, receipt: receipts[0].id! }
  }
  const addFile = (id: string, user = PERSON.id): Promise<unknown> =>
    d1
      .prepare(
        `INSERT INTO receipt_files (id, user_id, content_type, byte_size, created_at)
         VALUES (?, ?, 'image/jpeg', 100, '2026-10-05T10:00:00.000Z')`,
      )
      .bind(id, user)
      .run()
  const waiting = async (): Promise<string[]> =>
    (
      await d1
        .prepare('SELECT id FROM ai_expected_receipts ORDER BY rowid')
        .bind()
        .all<{ id: string }>()
    ).results.map((row) => row.id)

  it('stops waiting for them, and leaves those of other batches', async () => {
    // #given
    const { batch, id } = await aiAdds()
    await aiExpects(id, { batch })
    const other = await aiExpects(await personAdds())

    // #when
    const result = await ledger.undo(PERSON, batch)

    // #then
    expect(result).toEqual({ ...ALL_UNDONE, stopped_waiting: 1 })
    expect(await waiting()).toEqual([other.receipt])
    expect(await getBatch(d1, PERSON.id, batch, new Date())).toMatchObject({
      waiting_receipts: 0,
      can_undo: false,
    })
  })

  it.each<[string, (batch: string) => Promise<unknown>]>([
    ['the person', (batch) => ledger.undo(PERSON, batch)],
    ['its connection', (batch) => ledger.undoOwn(PERSON, CONNECTION, batch)],
  ])('works for %s when the batch did nothing else', async (_name, undo) => {
    // #given
    const { batch } = await aiExpects(await personAdds())

    // #then
    expect(await undo(batch)).toEqual({ ...ALL_UNDONE, undone: 0, stopped_waiting: 1 })
    expect(await waiting()).toEqual([])
    expect(await getBatch(d1, PERSON.id, batch, new Date())).toMatchObject({
      undone_at: expect.any(String),
    })
    await expect(undo(batch)).rejects.toThrow('Nothing in this batch is left to undo')
    await everywhere()
  })

  it('has nothing left to undo once its only file is expected in another batch', async () => {
    // #given
    const expense = await personAdds()
    const { batch } = await aiExpects(expense)
    await aiExpects(expense)

    // #then
    await expect(ledger.undo(PERSON, batch)).rejects.toMatchObject({
      name: 'InvalidEditError',
      message: 'Nothing in this batch is left to undo',
    })
    expect(await waiting()).toHaveLength(1)
  })

  it('stops waiting also when everything else is kept', async () => {
    // #given
    const { batch, id } = await aiAdds()
    await aiExpects(id, { batch })
    await personEdits(id, { amount: 700 })

    // #then
    expect((await ledger.undo(PERSON, batch)).kept).toMatchObject([{ id }])
    expect(await waiting()).toEqual([])
    expect(await undoneValues(batch)).toEqual([0])
  })

  it('marks a file that is there without its receipt as deleted, and no other', async () => {
    // #given
    const { batch, receipt } = await aiExpects(await personAdds())
    const received = await aiExpects(await personAdds(), { batch })
    const ofAnother = await aiExpects(await personAdds(), { batch })
    await d1
      .prepare("UPDATE ai_expected_receipts SET received_at = '2026-10-06' WHERE id = ?")
      .bind(received.receipt)
      .run()
    await addFile(receipt)
    await addFile(received.receipt)
    await addFile(ofAnother.receipt, 'person-b')
    await addFile('unrelated')

    // #when
    await ledger.undo(PERSON, batch)

    // #then
    expect(await erasedAt(receipt)).toEqual(expect.any(String))
    for (const kept of [received.receipt, ofAnother.receipt, 'unrelated']) {
      expect(await erasedAt(kept)).toBeNull()
    }
    expect(await waiting()).toEqual([received.receipt])
  })
})

describe('undoing an addition', () => {
  it('deletes the expense', async () => {
    // #given
    const { batch, id } = await aiAdds()

    // #when
    const result = await ledger.undo(PERSON, batch)

    // #then
    expect(result).toEqual(ALL_UNDONE)
    expect(await onPhone(id)).toMatchObject({ deleted: 1 })
    expect(await undoneValues(batch)).toEqual([1])
    await everywhere()
  })

  describe('an expense that came back with a receipt the person had attached meanwhile', () => {
    const fromBank = (): NewExpense => coffee({ external_id: 'example-bank-1' })

    // The phone was offline while the first batch was undone.
    async function addedBackWithReceipt(): Promise<{ batch: string; id: string }> {
      const first = await aiAdds(fromBank())
      await syncDevice(d1, phone)
      await ledger.undo(PERSON, first.batch)
      await attachOn(phone, 'receipt-1', first.id)
      const again = await aiAdds(fromBank())
      expect(again.id).toBe(first.id)
      expect(await onPhone(again.id)).toMatchObject({ deleted: 0, receipts: 'receipt-1' })
      return again
    }

    it('stays, with its receipt', async () => {
      // #given
      const { batch, id } = await addedBackWithReceipt()

      // #when
      const result = await ledger.undo(PERSON, batch)

      // #then
      expect(result).toEqual(
        keeps('Coffee at Corner Cafe', 'It has a receipt that was there before'),
      )
      expect(await onPhone(id)).toMatchObject({ deleted: 0, receipts: 'receipt-1' })
      expect([await undoneValues(batch), await erasedAt('receipt-1')]).toEqual([[0], null])
      await everywhere()
    })

    it('is deleted again when the receipt was erased after the AI deleted it', async () => {
      // #given
      const { batch, id } = await addedBackWithReceipt()
      await aiDeletes(id, { batch })
      daysLater(31)

      // #then
      expect(await ledger.undo(PERSON, batch)).toEqual({
        ...ALL_UNDONE,
        undone: 2,
        receipts_erased: 1,
      })
      expect(await onPhone(id)).toMatchObject({ deleted: 1 })
    })

    it('is said to be changed when the person removed the receipt', async () => {
      // #given
      const { batch } = await addedBackWithReceipt()
      await onLaptop(() =>
        changeReceipt(laptop.db, PERSON.id, 'receipt-1', { deleted_at: new Date().toISOString() }),
      )

      // #then
      expect(await ledger.undo(PERSON, batch)).toEqual(
        keeps('Coffee at Corner Cafe', 'It was changed later'),
      )
    })
  })

  it('has nothing to do when the person already deleted it', async () => {
    // #given
    const { batch, id } = await aiAdds()
    await personDeletes(id)

    // #when
    const result = await ledger.undo(PERSON, batch)

    // #then
    expect(result).toEqual(ALL_UNDONE)
    expect(await onPhone(id)).toMatchObject({ deleted: 1 })
    expect(await undoneValues(batch)).toEqual([2])
    await everywhere()
  })

  it.each<[string, (id: string) => Promise<unknown>, object]>([
    ['its amount', (id) => personEdits(id, { amount: 700 }), { amount: 700 }],
    [
      'its tags',
      (id) => onLaptop(() => tagExpense(laptop.db, PERSON.id, id, ['trip'])),
      { tags: 'trip,work' },
    ],
    [
      'its receipts',
      (id) => personAttaches('receipt-1', id),
      { receipts: 'receipt-1', amount: 450 },
    ],
  ])('keeps the expense when the person changed %s', async (_name, change, expected) => {
    // #given
    const { batch, id } = await aiAdds()
    await change(id)

    // #when
    const result = await ledger.undo(PERSON, batch)

    // #then
    expect(result).toEqual(keeps('Coffee at Corner Cafe', 'It was changed later'))
    expect(await onPhone(id)).toMatchObject({ deleted: 0, ...expected })
    expect(await undoneValues(batch)).toEqual([0])
    await everywhere()
  })

  it('keeps an expense that the person reviewed, until the review is empty again', async () => {
    // #given
    const { batch, id } = await aiAdds()
    const review = (planned_uses: number | null): Promise<unknown> =>
      onLaptop(async () => {
        const live = (await getEditableExpense(laptop.db, PERSON.id, id))!
        await saveExpenseReview(laptop.db, PERSON.id, live, { planned_uses })
      })
    await review(10)

    // #then
    expect(await ledger.undo(PERSON, batch)).toEqual(
      keeps('Coffee at Corner Cafe', 'It has a review'),
    )
    await review(null)
    expect(await ledger.undo(PERSON, batch)).toEqual(ALL_UNDONE)
  })

  it('says that a reviewed expense was changed when it was', async () => {
    // #given
    const { batch, id } = await aiAdds()
    await onLaptop(async () => {
      const live = (await getEditableExpense(laptop.db, PERSON.id, id))!
      await saveExpenseReview(laptop.db, PERSON.id, live, { planned_uses: 10 })
    })
    await personEdits(id, { amount: 700 })

    // #then
    expect(await ledger.undo(PERSON, batch)).toEqual(
      keeps('Coffee at Corner Cafe', 'It was changed later'),
    )
  })
})

describe('undoing a change', () => {
  it('puts back the values and the tags', async () => {
    // #given
    const id = await personAdds()
    const [categoryId, panelId] = [
      await personAddsGroup('categories'),
      await personAddsGroup('panels'),
    ]
    const before = await onPhone(id)
    const { batch } = await aiChanges(id, {
      date: '2026-10-09',
      amount: '12',
      description: 'Boots',
      category_id: categoryId,
      panel_id: panelId,
      tags: ['trip'],
    })
    expect(await onPhone(id)).toMatchObject({ amount: 1200, category_id: categoryId, tags: 'trip' })

    // #when
    const result = await ledger.undo(PERSON, batch)

    // #then
    expect(result).toEqual(ALL_UNDONE)
    expect(await onPhone(id)).toEqual(before)
    await everywhere()
  })

  it('puts back an empty description', async () => {
    // #given
    const id = await personAdds({ description: undefined })
    const { batch } = await aiChanges(id, { description: 'Boots' })

    // #when
    await ledger.undo(PERSON, batch)

    // #then
    expect(await onPhone(id)).toMatchObject({ description: null })
  })

  it('puts back what the app itself would refuse: a long description and an archived panel', async () => {
    // #given
    const oldPanel = await personAddsGroup('panels')
    const description = 'a'.repeat(501)
    const id = await personAdds({ description, panelId: oldPanel })
    const { batch } = await aiChanges(id, { description: 'Boots', panel_id: place.panelId })
    await onLaptop(() => changePanel(laptop.db, PERSON.id, oldPanel, { is_archived: 1 }))

    // #when
    const result = await ledger.undo(PERSON, batch)

    // #then
    expect(result).toEqual(ALL_UNDONE)
    expect(await onPhone(id)).toMatchObject({ description, panel_id: oldPanel })
    await everywhere()
  })

  it.each<[GroupTable, 'category_id' | 'panel_id']>([
    ['categories', 'category_id'],
    ['panels', 'panel_id'],
  ])('keeps the change when the old group in %s was deleted', async (table, column) => {
    // #given
    const old = await personAddsGroup(table)
    const id = await personAdds(table === 'panels' ? { panelId: old } : { categoryId: old })
    const now = table === 'panels' ? place.panelId : place.categoryId
    const { batch } = await aiChanges(id, { [column]: now })
    await personDeletesGroup(table, old)

    // #when
    const result = await ledger.undo(PERSON, batch)

    // #then
    expect(result).toEqual(keeps('Shoes', 'Its old category or panel was deleted'))
    expect(await onPhone(id)).toMatchObject({ [column]: now, deleted: 0 })
    await everywhere()
  })

  it('puts back the values also when the person attached or removed a receipt since', async () => {
    // #given
    const id = await personAdds()
    await personAttaches('receipt-1', id)
    const { batch } = await aiChanges(id, { amount: '12' })
    await personAttaches('receipt-2', id)
    await onLaptop(() =>
      changeReceipt(laptop.db, PERSON.id, 'receipt-1', { deleted_at: new Date().toISOString() }),
    )

    // #when
    const result = await ledger.undo(PERSON, batch)

    // #then
    expect(result).toEqual(ALL_UNDONE)
    expect(await onPhone(id)).toMatchObject({ amount: 9900, receipts: 'receipt-2' })
    await everywhere()
  })

  it('keeps an expense that the person changed later, under its new name', async () => {
    // #given
    const id = await personAdds()
    const { batch } = await aiChanges(id, { amount: '12' })
    await personEdits(id, { description: 'Running shoes' })

    // #when
    const result = await ledger.undo(PERSON, batch)

    // #then
    expect(result).toEqual(keeps('Running shoes', 'It was changed later'))
    expect(await onPhone(id)).toMatchObject({ amount: 1200, description: 'Running shoes' })
    await everywhere()
  })

  it.each<[string, (id: string, categoryId: string) => Promise<unknown>]>([
    ['the person', (id) => personDeletes(id)],
    ['the person, with its category', (_id, group) => personDeletesGroup('categories', group)],
  ])('leaves an expense deleted that was deleted by %s', async (_name, remove) => {
    // #given
    const categoryId = await personAddsGroup('categories')
    const id = await personAdds({ categoryId }, [])
    const { batch } = await aiChanges(id, { amount: '12' })
    await remove(id, categoryId)

    // #when
    const result = await ledger.undo(PERSON, batch)

    // #then
    expect(result).toEqual(keeps('Shoes', 'It was deleted later'))
    expect((await onPhone(id))?.deleted ?? 1).toBe(1)
    await everywhere()
  })
})

describe('undoing a deletion', () => {
  it('restores the expense, its tags and the receipts removed with it', async () => {
    // #given
    const id = await personAdds()
    await personAttaches('receipt-1', id)
    await personAttaches('receipt-2', id)
    await onLaptop(() =>
      changeReceipt(laptop.db, PERSON.id, 'receipt-1', { deleted_at: new Date().toISOString() }),
    )
    const before = await onPhone(id)
    const { batch } = await aiDeletes(id)
    expect(await onPhone(id)).toMatchObject({ deleted: 1, receipts: null })

    // #when
    const result = await ledger.undo(PERSON, batch)

    // #then
    expect(result).toEqual(ALL_UNDONE)
    expect(await onPhone(id)).toEqual(before)
    expect(before).toMatchObject({ receipts: 'receipt-2', tags: 'sport' })
    expect([await erasedAt('receipt-1'), await erasedAt('receipt-2')]).toEqual([
      expect.any(String),
      null,
    ])
    await everywhere()
  })

  it('leaves out receipts removed over 30 days ago, and still undoes an earlier change', async () => {
    // #given
    const id = await personAdds()
    await personAttaches('receipt-1', id)
    const { batch } = await aiChanges(id, { amount: '12' })
    await aiDeletes(id, { batch })
    daysLater(31)

    // #when
    const result = await ledger.undo(PERSON, batch)

    // #then
    expect(result).toEqual({ ...ALL_UNDONE, undone: 2, receipts_erased: 1 })
    expect(await onPhone(id)).toMatchObject({ amount: 9900, deleted: 0, receipts: null })
    expect(await erasedAt('receipt-1')).toEqual(expect.any(String))
    await everywhere()
  })

  it('restores the receipts after 29 days', async () => {
    // #given
    const id = await personAdds()
    await personAttaches('receipt-1', id)
    const { batch } = await aiDeletes(id)
    daysLater(29)

    // #then
    expect(await ledger.undo(PERSON, batch)).toEqual(ALL_UNDONE)
    expect(await onPhone(id)).toMatchObject({ receipts: 'receipt-1' })
  })

  it('has nothing to do when the expense is already back', async () => {
    // #given
    const id = await personAdds()
    await syncDevice(d1, phone)
    const { batch } = await aiDeletes(id)
    await phoneBringsBack(id, { amount: 5000 })

    // #when
    const result = await ledger.undo(PERSON, batch)

    // #then
    expect(result).toEqual(ALL_UNDONE)
    expect(await onPhone(id)).toMatchObject({ amount: 5000, deleted: 0 })
    expect(await undoneValues(batch)).toEqual([2])
    await everywhere()
  })

  it('puts back the receipts of an expense that is already back', async () => {
    // #given
    const id = await personAdds()
    await personAttaches('receipt-1', id)
    await syncDevice(d1, phone)
    const { batch } = await aiDeletes(id)
    await phoneBringsBack(id, { amount: 5000 })
    expect(await onPhone(id)).toMatchObject({ deleted: 0, receipts: null })

    // #when
    const result = await ledger.undo(PERSON, batch)

    // #then
    expect(result).toEqual(ALL_UNDONE)
    expect(await onPhone(id)).toMatchObject({ amount: 5000, receipts: 'receipt-1' })
    expect([await undoneValues(batch), await erasedAt('receipt-1')]).toEqual([[1], null])
    await everywhere()
  })

  it('puts them back also when the person’s own change to it is kept', async () => {
    // #given
    const id = await personAdds()
    await personAttaches('receipt-1', id)
    await syncDevice(d1, phone)
    const { batch } = await aiDeletes(id)
    await phoneBringsBack(id, { amount: 5000 })
    await aiChanges(id, { amount: '60' }, { batch })
    await personEdits(id, { amount: 7000 })

    // #when
    const result = await ledger.undo(PERSON, batch)

    // #then
    expect(result).toEqual({ ...keeps('Shoes', 'It was changed later'), undone: 1 })
    expect(await onPhone(id)).toMatchObject({ amount: 7000, receipts: 'receipt-1' })
    await everywhere()
  })

  it('counts receipts of an expense that is already back after 30 days as erased', async () => {
    // #given
    const id = await personAdds()
    await personAttaches('receipt-1', id)
    await syncDevice(d1, phone)
    const { batch } = await aiDeletes(id)
    await phoneBringsBack(id, { amount: 5000 })
    daysLater(31)

    // #then
    expect(await ledger.undo(PERSON, batch)).toEqual({ ...ALL_UNDONE, receipts_erased: 1 })
    expect(await undoneValues(batch)).toEqual([2])
  })

  it.each<[string, Partial<ExpenseEdit>]>([
    ['amount', { amount: 5000 }],
    ['date', { date: '2026-10-08' }],
    ['description', { description: 'Boots' }],
  ])('leaves it deleted when it came back with another %s first', async (_name, values) => {
    // #given
    const id = await personAdds()
    await syncDevice(d1, phone)
    const { batch } = await aiDeletes(id)
    await phoneBringsBack(id, values)
    await personDeletes(id)

    // #when
    const result = await ledger.undo(PERSON, batch)

    // #then
    expect(result).toEqual(keeps(values.description ?? 'Shoes', 'It was deleted later'))
    expect(await onPhone(id)).toMatchObject({ deleted: 1 })
    await everywhere()
  })

  it('has nothing to do for an expense of the same batch that went for good', async () => {
    // #given
    const categoryId = await personAddsGroup('categories')
    const { batch, id } = await aiAdds(coffee({ category_id: categoryId, tags: [] }))
    await aiDeletes(id, { batch })
    await personDeletesGroup('categories', categoryId)

    // #then
    expect(await ledger.undo(PERSON, batch)).toEqual({ ...ALL_UNDONE, undone: 2 })
    expect(await undoneValues(batch)).toEqual([2, 2])
  })

  it('finishes such a batch also after its addition was already undone', async () => {
    // #given
    const categoryId = await personAddsGroup('categories')
    const { batch, id } = await aiAdds(coffee({ category_id: categoryId, tags: [] }))
    await syncDevice(d1, phone)
    await aiDeletes(id, { batch })
    await phoneBringsBack(id, { amount: 700 })
    await personDeletes(id)
    expect(await ledger.undo(PERSON, batch)).toMatchObject({ undone: 1, kept: [{ id }] })
    await personDeletesGroup('categories', categoryId)

    // #then
    expect(await ledger.undo(PERSON, batch)).toEqual(ALL_UNDONE)
    expect(await undoneValues(batch)).toEqual([2, 2])
  })

  it('restores it in the category its category was moved to', async () => {
    // #given
    const categoryId = await personAddsGroup('categories')
    const id = await personAdds({ categoryId })
    const { batch } = await aiDeletes(id)
    await personDeletesGroup('categories', categoryId, place.categoryId)

    // #then
    expect(await ledger.undo(PERSON, batch)).toEqual(ALL_UNDONE)
    expect(await onPhone(id)).toMatchObject({ category_id: place.categoryId, deleted: 0 })
    await everywhere()
  })

  it.each<GroupTable>(['categories', 'panels'])(
    'can’t restore it when it went for good with its group in %s',
    async (table) => {
      // #given
      const group = await personAddsGroup(table)
      const id = await personAdds(
        table === 'panels' ? { panelId: group } : { categoryId: group },
        [],
      )
      const { batch } = await aiDeletes(id)
      await personDeletesGroup(table, group)

      // #when
      const result = await ledger.undo(PERSON, batch)

      // #then
      expect(result).toEqual(
        keeps('Shoes', 'It can’t be restored, because its category or panel was deleted'),
      )
      expect(await onPhone(id)).toBeUndefined()
      await everywhere()
    },
  )

  describe('of a charge', () => {
    let first: string
    let september: string
    let october: string

    beforeEach(async () => {
      first = await personAdds(
        {
          panelId: place.monthlyPanelId,
          date: '2026-08-05',
          description: 'Gym',
          isRecurring: true,
          recurrenceType: 'monthly',
          recurrenceDay: 5,
        },
        [],
      )
      await onLaptop(() => generateRecurringExpenses(laptop.db, '2026-10-20'))
      const charges = await laptop.db.query<{ id: string }>(
        'SELECT id FROM expenses WHERE source_expense_id = ? ORDER BY date',
        [first],
      )
      ;[september, october] = charges.map((charge) => charge.id)
    })

    const personStopsAt = (id: string): Promise<unknown> =>
      onLaptop(async () =>
        removeRecurringSeries(
          laptop.db,
          PERSON.id,
          (await getEditableExpense(laptop.db, PERSON.id, id))!,
        ),
      )

    const seriesGoesOn = (): Promise<void> =>
      onLaptop(async () => {
        const saved = await updateExpense(laptop.db, first, { recurrenceEndDate: null })
        await logSeriesEnd(laptop.db, PERSON.id, saved!)
      })

    it('restores it while the series goes on', async () => {
      // #given
      const { batch } = await aiDeletes(october)

      // #then
      expect(await ledger.undo(PERSON, batch)).toEqual(ALL_UNDONE)
      expect(await onPhone(october)).toMatchObject({ deleted: 0 })
      await everywhere()
    })

    it('can’t restore it when the series was stopped before it', async () => {
      // #given
      const { batch } = await aiDeletes(october)
      await personStopsAt(september)

      // #when
      const result = await ledger.undo(PERSON, batch)

      // #then
      expect(result).toEqual(keeps('Gym', 'It can’t be restored, because its series was stopped'))
      expect(await onPhone(october)).toMatchObject({ deleted: 1 })
      await everywhere()
    })

    it('can still restore it after the category of its series was undone', async () => {
      // #given
      const { batch, id } = await aiAddsCategory()
      await aiChanges(first, { category_id: id })
      await personDeletes(first)
      const later = await aiDeletes(october)

      // #then
      expect(await ledger.undo(PERSON, batch)).toEqual(
        keeps('Cafes', 'It has deleted expenses that can still be restored', 'category'),
      )
      expect(await ledger.undo(PERSON, later.batch)).toEqual(ALL_UNDONE)
      expect(await onPhone(october)).toMatchObject({ deleted: 0 })
      expect(await ledger.undo(PERSON, batch)).toEqual(ALL_UNDONE)
      expect(await onPhone(october)).toMatchObject({ deleted: 0 })
      await everywhere()
    })

    it('moves a receipt on it to the tray when its series goes with a category', async () => {
      // #given
      const { batch, id } = await aiAddsCategory()
      await aiChanges(first, { category_id: id })
      await personAttaches('receipt-1', null)
      await syncDevice(d1, phone)
      for (const charge of [october, september, first]) await personDeletes(charge)
      await changeReceipt(phone.db, PERSON.id, 'receipt-1', { expense_key: `${first}:2026-10-05` })
      expect(await placeOnPhone('receipt-1')).toBe(`${first}:2026-10-05`)

      // #then
      expect(await ledger.undo(PERSON, batch)).toEqual(ALL_UNDONE)
      expect(await onPhone(october)).toBeUndefined()
      expect([await placeOnPhone('receipt-1'), await erasedAt('receipt-1')]).toEqual(['tray', null])
      await everywhere()
    })

    it('moves a receipt on it to the tray when its own category goes and its series stays', async () => {
      // #given
      const { batch, id } = await aiAddsCategory()
      await aiChanges(october, { category_id: id })
      await personAttaches('receipt-1', null)
      await syncDevice(d1, phone)
      await personDeletes(october)
      await changeReceipt(phone.db, PERSON.id, 'receipt-1', { expense_key: `${first}:2026-10-05` })
      await syncDevice(d1, phone)

      // #then
      expect(await ledger.undo(PERSON, batch)).toEqual(ALL_UNDONE)
      expect(await onPhone(october)).toMatchObject({ deleted: 1, category_id: place.categoryId })
      expect([await placeOnPhone('receipt-1'), await erasedAt('receipt-1')]).toEqual(['tray', null])
      await everywhere()
    })

    describe('that another device has under another ID, as older versions made it', () => {
      const DATE = '2026-10-05'

      beforeEach(async () => {
        await onLaptop(async () => {
          const [row] = await laptop.db.query('SELECT * FROM expenses WHERE id = ?', [october])
          const copy = { ...row, id: 'october-copy' }
          const columns = Object.keys(copy)
          await laptop.db.execute(
            `INSERT INTO expenses (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
            Object.values(copy),
          )
          await logSyncEntry(laptop.db, PERSON.id, 'expenses', 'october-copy', 'create', copy)
        })
      })

      it.each<[string, () => string[]]>([
        ['its series', () => [first]],
        ['the deleted one', () => [october]],
        ['both', () => [first, october]],
      ])('leaves its receipt there when %s goes with a category', async (_name, moved) => {
        // #given
        const { batch, id } = await aiAddsCategory()
        for (const charge of moved()) await aiChanges(charge, { category_id: id })
        for (const charge of new Set([october, ...moved()])) await personDeletes(charge)
        await personAttaches('receipt-1', `${first}:${DATE}`)
        expect(await onPhone('october-copy')).toMatchObject({ deleted: 0 })

        // #then
        expect(await ledger.undo(PERSON, batch)).toEqual(ALL_UNDONE)
        expect(await categoryOnPhone(id)).toEqual([])
        expect(await onPhone('october-copy')).toMatchObject({ deleted: 0 })
        expect(await placeOnPhone('receipt-1')).toBe(`${first}:${DATE}`)
        expect(await erasedAt('receipt-1')).toBeNull()
        await everywhere()
      })
    })

    it('restores it before the category that its series was moved to goes', async () => {
      // #given
      const { batch } = await aiDeletes(october)
      const { id } = await aiAddsCategory({ batch })
      await aiChanges(first, { category_id: id }, { batch })
      await personDeletes(first)

      // #when
      const result = await ledger.undo(PERSON, batch)

      // #then
      expect(result).toEqual({ ...keeps('Gym', 'It was deleted later'), undone: 2 })
      expect(await onPhone(october)).toMatchObject({ deleted: 0, category_id: place.categoryId })
      expect(await categoryOnPhone(id)).toEqual([])
      expect(await undoneValues(batch)).toEqual([1, 1, 0])
      await everywhere()
    })

    it('keeps that category while the series is stopped, and restores it once the series goes on', async () => {
      // #given
      const { batch } = await aiDeletes(october)
      const { id } = await aiAddsCategory({ batch })
      await aiChanges(first, { category_id: id }, { batch })
      await aiAdds(coffee(), { batch })
      await syncDevice(d1, phone)
      await personStopsAt(september)
      await personDeletes(first)

      // #then
      expect(await ledger.undo(PERSON, batch)).toEqual({
        undone: 1,
        kept: [
          expect.objectContaining({ id: first, reason: 'It was deleted later' }),
          expect.objectContaining({
            id: october,
            reason: 'It can’t be restored, because its series was stopped',
          }),
          expect.objectContaining({
            id,
            reason: 'It has deleted expenses that can still be restored',
          }),
        ],
        receipts_erased: 0,
        later_charges: 0,
        stopped_waiting: 0,
      })
      await phoneBringsBack(first, {})
      await seriesGoesOn()
      expect(await ledger.undo(PERSON, batch)).toEqual({ ...ALL_UNDONE, undone: 3 })
      expect(await onPhone(october)).toMatchObject({ deleted: 0 })
      expect(await onPhone(first)).toMatchObject({ deleted: 0, category_id: place.categoryId })
      expect(await categoryOnPhone(id)).toEqual([])
      await everywhere()
    })

    it('restores one from before the series was stopped', async () => {
      // #given
      const { batch } = await aiDeletes(september)
      await personStopsAt(october)

      // #then
      expect(await ledger.undo(PERSON, batch)).toEqual(ALL_UNDONE)
      expect(await onPhone(september)).toMatchObject({ deleted: 0 })
      await everywhere()
    })
  })
})

describe('undoing a change to a series', () => {
  let first: string

  beforeEach(async () => {
    first = await addSeries('2026-08-05')
  })

  async function addSeries(date: string): Promise<string> {
    const id = await personAdds(
      { panelId: place.monthlyPanelId, date, amount: 1500, description: 'Gym' },
      [],
    )
    await appAddsUntil('2026-10-20')
    return id
  }

  const appAddsUntil = (day: string): Promise<unknown> =>
    onLaptop(() => generateRecurringExpenses(laptop.db, day))

  const personMovesTo = (day: number): Promise<unknown> =>
    onLaptop(async () => {
      const charge = (await getEditableExpense(laptop.db, PERSON.id, first))!
      await changeRecurrenceDay(laptop.db, PERSON.id, charge, day)
    })

  async function chargeOf(month: string): Promise<string> {
    const [row] = await laptop.db.query<{ id: string }>(
      'SELECT id FROM expenses WHERE source_expense_id = ? AND date LIKE ?',
      [first, `${month}%`],
    )
    return row.id
  }

  const datesOnPhone = async (today = '2026-10-20'): Promise<string[]> => {
    await syncDevice(d1, phone)
    await generateRecurringExpenses(phone.db, today)
    const rows = await phone.db.query<{ date: string }>(
      'SELECT date FROM expenses WHERE deleted_at IS NULL ORDER BY date',
    )
    return rows.map((row) => row.date)
  }

  const UNTIL_OCTOBER = ['2026-08-05', '2026-09-05', '2026-10-05']

  it('moves it back to its old day', async () => {
    // #given
    const { batch } = await aiChangesSeries(first, { day: 23 })

    // #then
    expect(await ledger.undo(PERSON, batch)).toEqual(ALL_UNDONE)
    await everywhere()
    expect(await datesOnPhone('2026-11-30')).toEqual([...UNTIL_OCTOBER, '2026-11-05'])
  })

  it('keeps the charge that the app added on the new day, and counts it', async () => {
    // #given
    const { batch } = await aiChangesSeries(first, { day: 2 })
    const untilNovember = [...UNTIL_OCTOBER, '2026-11-02']
    expect(await datesOnPhone('2026-11-03')).toEqual(untilNovember)
    await syncDevice(d1, phone)

    // #then
    expect(await ledger.undo(PERSON, batch)).toEqual({ ...ALL_UNDONE, later_charges: 1 })
    expect(await datesOnPhone('2026-12-31')).toEqual([...untilNovember, '2026-12-05'])
  })

  it('doesn’t count a charge on the new day that gives way to the one on the old day', async () => {
    // #given
    await syncDevice(d1, phone)
    const { batch } = await aiChangesSeries(first, { day: 2 })
    await generateRecurringExpenses(phone.db, '2026-11-20')
    await appAddsUntil('2026-11-20')
    await syncDevice(d1, phone)

    // #then
    expect(await ledger.undo(PERSON, batch)).toEqual(ALL_UNDONE)
    expect(await datesOnPhone('2026-11-20')).toEqual([...UNTIL_OCTOBER, '2026-11-05'])
  })

  it('moves it back to day 31, which the database can’t store', async () => {
    // #given
    await personDeletes(first)
    for (const month of ['2026-09', '2026-10']) await personDeletes(await chargeOf(month))
    first = await addSeries('2026-08-31')
    const { batch } = await aiChangesSeries(first, { day: 5 })

    // #then
    expect(await ledger.undo(PERSON, batch)).toEqual(ALL_UNDONE)
    expect(await datesOnPhone('2026-10-31')).toEqual(['2026-08-31', '2026-09-30', '2026-10-31'])
  })

  it('lets a stopped series go on, with its charges and their receipts', async () => {
    // #given
    await personAttaches('receipt-1', `${first}:2026-10-05`)
    const { batch } = await aiChangesSeries(first, { stop_after: true })
    expect(await datesOnPhone('2026-11-30')).toEqual(['2026-08-05'])
    expect(await placeOnPhone('receipt-1')).toBe('removed')

    // #then
    expect(await ledger.undo(PERSON, batch)).toEqual({ ...ALL_UNDONE, undone: 3 })
    expect(await placeOnPhone('receipt-1')).toBe(`${first}:2026-10-05`)
    await everywhere()
    expect(await datesOnPhone('2026-11-30')).toEqual([...UNTIL_OCTOBER, '2026-11-05'])
  })

  it('brings back a charge that a device added before it knew of the stop', async () => {
    // #given
    await syncDevice(d1, phone)
    const { batch } = await aiChangesSeries(await chargeOf('2026-10'), { stop_after: true })
    await generateRecurringExpenses(phone.db, '2026-11-20')
    expect(await datesOnPhone()).toEqual(UNTIL_OCTOBER)

    // #then
    expect(await ledger.undo(PERSON, batch)).toEqual(ALL_UNDONE)
    expect(await datesOnPhone()).toEqual([...UNTIL_OCTOBER, '2026-11-05'])
    await everywhere()
  })

  it('brings back a first charge that the same batch deleted after the stop', async () => {
    // #given
    const { batch } = await aiChangesSeries(first, { stop_after: true })
    await aiDeletes(first, { batch })
    expect(await datesOnPhone()).toEqual([])

    // #then
    expect(await ledger.undo(PERSON, batch)).toEqual({ ...ALL_UNDONE, undone: 4 })
    expect(await datesOnPhone()).toEqual(UNTIL_OCTOBER)
    await everywhere()
  })

  it('leaves an amount that the person changed later', async () => {
    // #given
    const { batch } = await aiChangesSeries(first, { day: 23 })
    await personEdits(first, { amount: 2000 })

    // #then
    expect(await ledger.undo(PERSON, batch)).toEqual(ALL_UNDONE)
    expect(await onPhone(first)).toMatchObject({ amount: 2000 })
    expect(await datesOnPhone('2026-11-30')).toEqual([...UNTIL_OCTOBER, '2026-11-05'])
  })

  it('counts a later charge on the new day once, whatever the person changed since', async () => {
    // #given
    for (const month of ['2026-09', '2026-10']) await personDeletes(await chargeOf(month))
    const { batch } = await aiChangesSeries(first, { day: 6 })
    await appAddsUntil('2026-11-20')
    await personEdits(first, { amount: 2000 })

    // #then
    expect(await ledger.undo(PERSON, batch)).toEqual({ ...ALL_UNDONE, later_charges: 1 })
  })

  it.each<[string, () => Promise<unknown>]>([
    ['moved to another day', () => personMovesTo(10)],
    [
      'stopped',
      () =>
        onLaptop(async () => {
          const october = await chargeOf('2026-10')
          const charge = (await getEditableExpense(laptop.db, PERSON.id, october))!
          await removeRecurringSeries(laptop.db, PERSON.id, charge)
        }),
    ],
  ])('keeps the series when the person %s it later', async (_name, change) => {
    // #given
    const { batch } = await aiChangesSeries(first, { day: 23 })
    await change()

    // #then
    expect(await ledger.undo(PERSON, batch)).toEqual(keeps('Gym', 'Its series was changed later'))
  })

  it('still puts back the amount when only the series was changed later', async () => {
    // #given
    const { batch } = await aiChanges(first, { amount: '20' })
    await aiChangesSeries(first, { day: 23 }, { batch })
    await personMovesTo(10)

    // #then
    const { undone, kept } = await ledger.undo(PERSON, batch)
    expect([undone, kept.map(({ reason }) => reason)]).toEqual([
      1,
      ['Its series was changed later'],
    ])
    expect(await onPhone(first)).toMatchObject({ amount: 1500 })
  })

  it('puts the series back when a later batch changed only the amount', async () => {
    // #given
    const { batch } = await aiChangesSeries(first, { day: 23 })
    await aiChanges(first, { amount: '20' })

    // #then
    expect(await ledger.undo(PERSON, batch)).toEqual(ALL_UNDONE)
    expect(await onPhone(first)).toMatchObject({ amount: 2000 })
  })

  it('puts the amount back when a later batch changed only the series', async () => {
    // #given
    const { batch } = await aiChanges(first, { amount: '20' })
    await aiChangesSeries(first, { day: 23 })

    // #then
    expect(await ledger.undo(PERSON, batch)).toEqual(ALL_UNDONE)
    expect(await datesOnPhone('2026-11-30')).toEqual([...UNTIL_OCTOBER, '2026-11-23'])
  })

  it('keeps the day that the person set back after a later batch changed it', async () => {
    // #given
    const { batch } = await aiChangesSeries(first, { day: 23 })
    await aiChangesSeries(first, { day: 10 })
    await personMovesTo(23)

    // #then
    expect(await ledger.undo(PERSON, batch)).toEqual(keeps('Gym', 'Its series was changed later'))
  })

  it('keeps a series whose first charge the person deleted, and says so once', async () => {
    // #given
    const { batch } = await aiChanges(first, { amount: '20' })
    await aiChangesSeries(first, { day: 23 }, { batch })
    await personDeletes(first)

    // #then
    expect(await ledger.undo(PERSON, batch)).toEqual(keeps('Gym', 'It was deleted later'))
  })
})

describe('undoing a category', () => {
  it('deletes it when it is empty', async () => {
    // #given
    const { batch, id } = await aiAddsCategory()

    // #then
    expect(await ledger.undo(PERSON, batch)).toEqual(ALL_UNDONE)
    expect(await categoryOnPhone(id)).toEqual([])
    await everywhere()
  })

  it('deletes it with the expenses of the same batch, also ones it deleted itself', async () => {
    // #given
    const { batch, id } = await aiAddsCategory()
    const first = await aiAdds(coffee({ category_id: id, tags: [] }), { batch })
    const second = await aiAdds(coffee({ category_id: id, tags: [] }), { batch })
    await aiDeletes(second.id, { batch })

    // #then
    expect(await ledger.undo(PERSON, batch)).toEqual({ ...ALL_UNDONE, undone: 4 })
    expect(await categoryOnPhone(id)).toEqual([])
    expect([await onPhone(first.id), await onPhone(second.id)]).toEqual([undefined, undefined])
    await everywhere()
  })

  it.each<[string, { name?: string; color?: string }]>([
    ['renamed', { name: 'Coffee places' }],
    ['recolored', { color: '#123456' }],
  ])('keeps it when the person %s it', async (_name, values) => {
    // #given
    const { batch, id } = await aiAddsCategory()
    await onLaptop(async () => {
      const category = await updateCategory(laptop.db, id, values)
      await logSyncEntry(laptop.db, PERSON.id, 'categories', id, 'update', { ...category })
    })

    // #then
    const name = values.name ?? 'Cafes'
    expect(await ledger.undo(PERSON, batch)).toEqual(
      keeps(name, 'It was changed later', 'category'),
    )
    expect(await categoryOnPhone(id)).toEqual([{ name }])
    await everywhere()
  })

  it('keeps it while the person’s expenses are in it', async () => {
    // #given
    const { batch, id } = await aiAddsCategory()
    const expense = await personAdds({ categoryId: id })

    // #then
    expect(await ledger.undo(PERSON, batch)).toEqual(keeps('Cafes', 'It has expenses', 'category'))
    expect(await onPhone(expense)).toMatchObject({ category_id: id, deleted: 0 })
    await everywhere()
  })

  it('moves a receipt to the tray that another device put on an expense deleted there', async () => {
    // #given
    const { batch, id } = await aiAddsCategory()
    const lunch = await aiAdds(coffee({ category_id: id, tags: [] }), { batch })
    await personAttaches('receipt-1', null)
    await personAttaches('receipt-2', lunch.id)
    await syncDevice(d1, phone)
    await personDeletes(lunch.id)
    await changeReceipt(phone.db, PERSON.id, 'receipt-1', { expense_key: lunch.id })
    expect(await placeOnPhone('receipt-1')).toBe(lunch.id)

    // #then
    expect(await ledger.undo(PERSON, batch)).toEqual({ ...ALL_UNDONE, undone: 2 })
    expect(await categoryOnPhone(id)).toEqual([])
    expect(await onPhone(lunch.id)).toBeUndefined()
    expect([await placeOnPhone('receipt-1'), await erasedAt('receipt-1')]).toEqual(['tray', null])
    expect(await placeOnPhone('receipt-2')).toBe('removed')
    await everywhere()
  })

  it('has nothing to do when the person already deleted it', async () => {
    // #given
    const { batch, id } = await aiAddsCategory()
    await personDeletesGroup('categories', id)

    // #then
    expect(await ledger.undo(PERSON, batch)).toEqual(ALL_UNDONE)
    expect(await undoneValues(batch)).toEqual([2])
  })

  it('keeps it until a later batch’s deletion of an expense in it is undone', async () => {
    // #given
    const expense = await personAdds()
    const { batch, id } = await aiAddsCategory()
    const later = await aiChanges(expense, { category_id: id })
    await aiDeletes(expense, { batch: later.batch })

    // #then
    expect(await ledger.undo(PERSON, batch)).toEqual(
      keeps('Cafes', 'It has deleted expenses that can still be restored', 'category'),
    )
    expect(await ledger.undo(PERSON, later.batch)).toEqual({ ...ALL_UNDONE, undone: 2 })
    expect(await ledger.undo(PERSON, batch)).toEqual(ALL_UNDONE)
    expect(await onPhone(expense)).toMatchObject({ category_id: place.categoryId, deleted: 0 })
    expect(await categoryOnPhone(id)).toEqual([])
    await everywhere()
  })
})

describe('later charges of a series', () => {
  let august: string
  const personSyncsOn = (day: string): Promise<unknown> =>
    onLaptop(() => generateRecurringExpenses(laptop.db, day))

  const chargeOf = async (month: string): Promise<string> => {
    const [charge] = await laptop.db.query<{ id: string }>(
      `SELECT id FROM expenses WHERE (id = ? OR source_expense_id = ?) AND date LIKE ?`,
      [august, august, `${month}%`],
    )
    return charge.id
  }

  const amounts = async (): Promise<unknown[]> => {
    await syncDevice(d1, phone)
    const rows = await phone.db.query<{ amount: number }>(
      `SELECT amount FROM expenses
       WHERE (id = ? OR source_expense_id = ?) AND deleted_at IS NULL ORDER BY date`,
      [august, august],
    )
    return rows.map((row) => row.amount)
  }

  const counted = (count: number, undone = 1): object => ({
    ...ALL_UNDONE,
    undone,
    later_charges: count,
  })

  beforeEach(async () => {
    august = await personAdds({
      panelId: place.monthlyPanelId,
      date: '2026-08-05',
      amount: 100_000,
      description: 'Rent',
      isRecurring: true,
      recurrenceType: 'monthly',
      recurrenceDay: 5,
    })
    await personSyncsOn('2026-10-20')
  })

  it('are counted when they copied an edit that was undone, and stay as they are', async () => {
    // #given
    const { batch } = await aiChanges(await chargeOf('2026-10'), { amount: '1' })
    await personSyncsOn('2026-12-20')

    // #then
    expect(await ledger.undo(PERSON, batch)).toEqual(counted(2))
    expect(await amounts()).toEqual([100_000, 100_000, 100_000, 100, 100])
    await everywhere()
  })

  it('are counted once, without those that the undo puts back itself', async () => {
    // #given
    const { batch } = await aiChanges(await chargeOf('2026-10'), { amount: '1' })
    await aiChanges(await chargeOf('2026-09'), { amount: '1' }, { batch })
    await aiChanges(august, { amount: '1' }, { batch })
    await personSyncsOn('2026-11-20')

    // #then
    expect(await ledger.undo(PERSON, batch)).toEqual(counted(1, 3))
  })

  it.each<[string, Omit<ExpenseChange, 'id' | 'version'>]>([
    ['description', { description: 'Rent and parking' }],
    ['every field', { description: 'Rent and parking', amount: '1200', tags: ['home'] }],
  ])('are counted once each for a changed %s', async (_name, values) => {
    // #given
    const { batch } = await aiChanges(await chargeOf('2026-10'), values)
    await personSyncsOn('2026-12-20')

    // #then
    expect(await ledger.undo(PERSON, batch)).toEqual(counted(2))
  })

  it('are counted for a changed category', async () => {
    // #given
    const category_id = await personAddsGroup('categories')
    const { batch } = await aiChanges(await chargeOf('2026-10'), { category_id })
    await personSyncsOn('2026-12-20')

    // #then
    expect(await ledger.undo(PERSON, batch)).toEqual(counted(2))
  })

  it('are counted with the value of any of the undone edits', async () => {
    // #given
    const october = await chargeOf('2026-10')
    const { batch } = await aiChanges(october, { amount: '1' })
    await personSyncsOn('2026-11-20')
    await aiChanges(october, { amount: '2' }, { batch })

    // #then
    expect(await ledger.undo(PERSON, batch)).toEqual(counted(1, 2))
  })

  it('are counted when the undo also takes back a correction of them', async () => {
    // #given
    const { batch } = await aiChanges(await chargeOf('2026-10'), { amount: '1' })
    await personSyncsOn('2026-11-20')
    await aiChanges(await chargeOf('2026-11'), { amount: '1000' }, { batch })

    // #then
    expect(await ledger.undo(PERSON, batch)).toEqual(counted(1, 2))
    expect(await amounts()).toEqual([100_000, 100_000, 100_000, 100])
  })

  it.each<[string, (november: string) => Promise<unknown>]>([
    ['corrected', (november) => personEdits(november, { amount: 100_000 })],
    ['changed again', (november) => personEdits(november, { amount: 110_000 })],
    ['deleted', (november) => personDeletes(november)],
  ])('aren’t counted when the person %s them', async (_name, change) => {
    // #given
    const { batch } = await aiChanges(await chargeOf('2026-10'), { amount: '1' })
    await personSyncsOn('2026-11-20')
    await change(await chargeOf('2026-11'))

    // #then
    expect(await ledger.undo(PERSON, batch)).toEqual(counted(0))
  })

  it('aren’t counted when only an earlier charge has the value', async () => {
    // #given
    await personEdits(await chargeOf('2026-09'), { amount: 100 })
    const { batch } = await aiChanges(await chargeOf('2026-10'), { amount: '1' })

    // #then
    expect(await ledger.undo(PERSON, batch)).toEqual(counted(0))
  })

  it('aren’t counted when only the tags were changed', async () => {
    // #given
    const { batch } = await aiChanges(await chargeOf('2026-10'), { tags: ['home'] })
    await personSyncsOn('2026-11-20')

    // #then
    expect(await ledger.undo(PERSON, batch)).toEqual(counted(0))
  })

  it('aren’t counted when the edit is kept', async () => {
    // #given
    const { batch } = await aiChanges(await chargeOf('2026-10'), { amount: '1' })
    await personSyncsOn('2026-11-20')
    await personEdits(await chargeOf('2026-10'), { amount: 200 })

    // #then
    expect(await ledger.undo(PERSON, batch)).toEqual(keeps('Rent', 'It was changed later'))
  })

  it('are counted when they copied an earlier charge while the newest was deleted', async () => {
    // #given
    await personEdits(await chargeOf('2026-10'), { amount: 120_000 })
    const { batch } = await aiDeletes(await chargeOf('2026-10'))
    await personSyncsOn('2026-12-20')

    // #then
    expect(await ledger.undo(PERSON, batch)).toEqual(counted(2))
    expect(await amounts()).toEqual([100_000, 100_000, 120_000, 100_000, 100_000])
    await everywhere()
  })

  it('aren’t counted when they were there before the deletion', async () => {
    // #given
    await personEdits(await chargeOf('2026-09'), { amount: 120_000 })
    const { batch } = await aiDeletes(await chargeOf('2026-09'))

    // #then
    expect(await ledger.undo(PERSON, batch)).toEqual(counted(0))
  })

  it('aren’t counted when they had the value before the edit', async () => {
    // #given
    await personSyncsOn('2026-11-20')
    await personEdits(await chargeOf('2026-11'), { amount: 120_000 })
    const { batch } = await aiChanges(await chargeOf('2026-10'), { amount: '1200' })

    // #then
    expect(await ledger.undo(PERSON, batch)).toEqual(counted(0))
  })

  it('aren’t counted when they copied a charge between them and the edited one', async () => {
    // #given
    await personSyncsOn('2026-11-20')
    await personEdits(await chargeOf('2026-11'), { amount: 120_000 })
    const { batch } = await aiChanges(await chargeOf('2026-10'), { amount: '1200' })
    await personSyncsOn('2026-12-20')

    // #then
    expect(await ledger.undo(PERSON, batch)).toEqual(counted(0))
    expect(await amounts()).toEqual([100_000, 100_000, 100_000, 120_000, 120_000])
  })

  it('aren’t counted when they copied a charge between them and the deleted one', async () => {
    // #given
    await personSyncsOn('2026-11-20')
    await personEdits(await chargeOf('2026-10'), { amount: 120_000 })
    const { batch } = await aiDeletes(await chargeOf('2026-10'))
    await personSyncsOn('2026-12-20')

    // #then
    expect(await ledger.undo(PERSON, batch)).toEqual(counted(0))
    expect(await amounts()).toEqual([100_000, 100_000, 120_000, 100_000, 100_000])
  })

  it('are counted when the charge between them was deleted in the batch too', async () => {
    // #given
    await personSyncsOn('2026-11-20')
    await personEdits(await chargeOf('2026-10'), { amount: 120_000 })
    await personEdits(await chargeOf('2026-11'), { amount: 120_000 })
    const { batch } = await aiDeletes(await chargeOf('2026-10'))
    await aiDeletes(await chargeOf('2026-11'), { batch })
    await personSyncsOn('2026-12-20')

    // #then
    expect(await ledger.undo(PERSON, batch)).toEqual(counted(1, 2))
    expect(await amounts()).toEqual([100_000, 100_000, 120_000, 120_000, 100_000])
  })

  it('are counted for each batch when a charge between them was deleted at the time', async () => {
    // #given
    const edit = await aiChanges(await chargeOf('2026-09'), { amount: '1' })
    const deletion = await aiDeletes(await chargeOf('2026-10'))
    await personSyncsOn('2026-11-20')

    // #then
    expect(await ledger.undo(PERSON, deletion.batch)).toEqual(counted(1))
    expect(await ledger.undo(PERSON, edit.batch)).toEqual(counted(1))
    expect(await amounts()).toEqual([100_000, 100_000, 100_000, 100])
  })

  it('are counted when the person brought back the charge between them', async () => {
    // #given
    const october = await chargeOf('2026-10')
    await syncDevice(d1, phone)
    const { batch } = await aiChanges(await chargeOf('2026-09'), { amount: '1' })
    await aiDeletes(october, { batch })
    await personSyncsOn('2026-11-20')
    await phoneBringsBack(october, {})

    // #then
    expect(await ledger.undo(PERSON, batch)).toEqual(counted(1, 2))
    expect(await undoneValues(batch)).toEqual([1, 2])
    expect(await amounts()).toEqual([100_000, 100_000, 100_000, 100])
  })

  it('aren’t counted when they equal the restored charge they would have copied', async () => {
    // #given
    await personEdits(await chargeOf('2026-09'), { amount: 120_000 })
    const { batch } = await aiDeletes(await chargeOf('2026-09'))
    await aiDeletes(await chargeOf('2026-10'), { batch })
    await personSyncsOn('2026-11-20')

    // #then
    expect(await ledger.undo(PERSON, batch)).toEqual(counted(0, 2))
    expect(await amounts()).toEqual([100_000, 120_000, 100_000, 100_000])
  })

  it('aren’t counted when the person gave them the value after they copied another', async () => {
    // #given
    await personSyncsOn('2026-11-20')
    const { batch } = await aiChanges(await chargeOf('2026-10'), { amount: '1200' })
    await personSyncsOn('2026-12-20')
    await personEdits(await chargeOf('2026-12'), { amount: 120_000 })

    // #then
    expect(await ledger.undo(PERSON, batch)).toEqual(counted(0))
  })

  it.each<[string, (october: string) => Promise<{ batch: string }>]>([
    ['an edit', (october) => aiChanges(october, { amount: '1' })],
    ['a deletion', (october) => aiDeletes(october)],
  ])('are counted when each copied the one before it after %s', async (_name, change) => {
    // #given
    const october = await chargeOf('2026-10')
    await personEdits(october, { amount: 120_000 })
    const { batch } = await change(october)
    await personSyncsOn('2026-11-20')
    await personSyncsOn('2026-12-20')

    // #then
    expect(await ledger.undo(PERSON, batch)).toEqual(counted(2))
  })
})

describe('undoing a change to a receipt', () => {
  let shoes: string
  let lunch: string

  beforeEach(async () => {
    shoes = await personAdds()
    lunch = await personAdds({ description: 'Lunch' })
  })

  it('puts it back in the tray with the details it had', async () => {
    // #given
    const details = {
      vendor: 'Cafe',
      receipt_date: null,
      total: 45,
      currency: 'USD',
      unclear: '["total"]',
      scan_status: 'failed',
    } as const
    await personAttaches('receipt-1', null)
    await personChangesReceipt('receipt-1', details)
    const { batch } = await aiLinks('receipt-1', shoes, {
      vendor: 'Corner Cafe',
      date: '2026-10-05',
      total: '4.50',
    })

    // #then
    expect(await ledger.undo(PERSON, batch)).toEqual(ALL_UNDONE)
    expect(await placeOnPhone('receipt-1')).toBe('tray')
    const [row] = await phone.db.query("SELECT * FROM receipts WHERE id = 'receipt-1'")
    expect(row).toMatchObject(details)
    await everywhere()
  })

  it.each<[string, ReceiptChange, ReceiptChange]>([
    ['failed', {}, { scan_status: 'failed' }],
    ['read nothing', {}, { scan_status: 'done' }],
    ['was unsure', { scan_status: 'failed', unclear: '["date"]' }, { unclear: '["total"]' }],
  ])('leaves what the person’s own scan of it says when that %s', async (_name, before, scan) => {
    // #given
    await personAttaches('receipt-1', null)
    await personChangesReceipt('receipt-1', before)
    const { batch } = await aiLinks('receipt-1', shoes)
    await personChangesReceipt('receipt-1', scan)

    // #then
    expect(await ledger.undo(PERSON, batch)).toEqual(ALL_UNDONE)
    expect(await placeOnPhone('receipt-1')).toBe('tray')
    const [row] = await phone.db.query("SELECT * FROM receipts WHERE id = 'receipt-1'")
    expect(row).toMatchObject({ ...before, ...scan })
    await everywhere()
  })

  it('puts it back on the expense it was on', async () => {
    // #given
    await personAttaches('receipt-1', lunch)
    const { batch } = await aiLinks('receipt-1', shoes, { from_expense_id: lunch })
    expect(await placeOnPhone('receipt-1')).toBe(shoes)

    // #then
    expect(await ledger.undo(PERSON, batch)).toEqual(ALL_UNDONE)
    expect(await placeOnPhone('receipt-1')).toBe(lunch)
    await everywhere()
  })

  it('puts it in the tray when that expense is gone', async () => {
    // #given
    await personAttaches('receipt-1', lunch)
    const { batch } = await aiLinks('receipt-1', shoes, { from_expense_id: lunch })
    await personDeletes(lunch)

    // #then
    expect(await ledger.undo(PERSON, batch)).toEqual(ALL_UNDONE)
    expect(await placeOnPhone('receipt-1')).toBe('tray')
    await everywhere()
  })

  it('goes back to the start when it moved twice in the batch', async () => {
    // #given
    const { id: tea, batch } = await aiAdds()
    const options = { batch }
    await personAttaches('receipt-1', lunch)
    await aiLinks('receipt-1', shoes, { from_expense_id: lunch, options })
    await aiLinks('receipt-1', tea, { from_expense_id: shoes, vendor: 'Corner Cafe', options })

    // #then: the added expense goes too, because its receipt is off it by then.
    expect(await ledger.undo(PERSON, batch)).toEqual({ ...ALL_UNDONE, undone: 3 })
    expect(await placeOnPhone('receipt-1')).toBe(lunch)
    expect(await onPhone(tea)).toMatchObject({ deleted: 1 })
    await everywhere()
  })

  it.each<[string, (batch: string) => Promise<unknown>]>([
    [
      'moved on',
      (batch) => aiLinks('receipt-1', shoes, { from_expense_id: lunch, options: { batch } }),
    ],
    ['removed', (batch) => aiRemovesReceipt('receipt-1', lunch, { batch })],
  ])(
    'goes back to the start when it was linked, then %s, and that expense is gone',
    async (_name, then) => {
      // #given
      await personAttaches('receipt-1', null)
      const { batch } = await aiLinks('receipt-1', lunch, { vendor: 'Corner Cafe' })
      await then(batch)
      await personDeletes(lunch)

      // #then
      expect(await ledger.undo(PERSON, batch)).toEqual({ ...ALL_UNDONE, undone: 2 })
      expect(await placeOnPhone('receipt-1')).toBe('tray')
      const [row] = await phone.db.query("SELECT vendor FROM receipts WHERE id = 'receipt-1'")
      expect(row).toEqual({ vendor: null })
      await everywhere()
    },
  )

  it('goes back to the start over an expense that is gone and one that isn’t', async () => {
    // #given
    const tea = await personAdds({ description: 'Tea' })
    await personAttaches('receipt-1', null)
    const { batch } = await aiLinks('receipt-1', shoes)
    const options = { batch }
    await aiLinks('receipt-1', lunch, { from_expense_id: shoes, options })
    await aiLinks('receipt-1', tea, { from_expense_id: lunch, options })
    await personDeletes(lunch)

    // #then
    expect(await ledger.undo(PERSON, batch)).toEqual({ ...ALL_UNDONE, undone: 3 })
    expect(await placeOnPhone('receipt-1')).toBe('tray')
  })

  it('takes back a deletion of its expense in the same batch first', async () => {
    // #given
    await personAttaches('receipt-1', null)
    const { batch } = await aiLinks('receipt-1', shoes)
    await aiDeletes(shoes, { batch })
    expect(await placeOnPhone('receipt-1')).toBe('removed')

    // #then
    expect(await ledger.undo(PERSON, batch)).toEqual({ ...ALL_UNDONE, undone: 2 })
    expect(await onPhone(shoes)).toMatchObject({ deleted: 0, receipts: null })
    expect([await placeOnPhone('receipt-1'), await erasedAt('receipt-1')]).toEqual(['tray', null])
    await everywhere()
  })

  it('moves it back to an expense that the same batch deleted afterwards', async () => {
    // #given
    await personAttaches('receipt-1', lunch)
    const { batch } = await aiLinks('receipt-1', shoes, { from_expense_id: lunch })
    await aiDeletes(lunch, { batch })

    // #then
    expect(await ledger.undo(PERSON, batch)).toEqual({ ...ALL_UNDONE, undone: 2 })
    expect(await onPhone(lunch)).toMatchObject({ deleted: 0, receipts: 'receipt-1' })
    await everywhere()
  })

  it('moves it back to an expense that the same batch deleted before', async () => {
    // #given
    await syncDevice(d1, phone)
    const { batch } = await aiDeletes(lunch)
    await attachOn(phone, 'receipt-1', lunch)
    await aiLinks('receipt-1', shoes, { options: { batch } })

    // #then
    expect(await ledger.undo(PERSON, batch)).toEqual({ ...ALL_UNDONE, undone: 2 })
    expect(await onPhone(lunch)).toMatchObject({ deleted: 0, receipts: 'receipt-1' })
    await everywhere()
  })

  it('puts it back in the tray when it came from an expense that is still gone', async () => {
    // #given
    await syncDevice(d1, phone)
    await aiDeletes(lunch)
    await attachOn(phone, 'receipt-1', lunch)
    const { batch } = await aiLinks('receipt-1', shoes, { options: { summary: 'Tidy up' } })

    // #then
    expect(await ledger.undo(PERSON, batch)).toEqual(ALL_UNDONE)
    await syncDevice(d1, phone)
    expect((await getUnlinkedReceipts(phone.db)).map(({ id }) => id)).toEqual(['receipt-1'])
    await everywhere()
  })

  it.each<[string, ReceiptChange, 'tray' | 'on the expense']>([
    ['moved it to the tray', { expense_key: null }, 'tray'],
    ['corrected it', { total: 100 }, 'on the expense'],
  ])('keeps it when the person %s', async (_name, change, place) => {
    // #given
    await personAttaches('receipt-1', null)
    const { batch } = await aiLinks('receipt-1', shoes, { vendor: 'Corner Cafe' })
    await personChangesReceipt('receipt-1', change)

    // #then
    expect(await ledger.undo(PERSON, batch)).toEqual(
      keeps('Corner Cafe', 'It was changed later', 'receipt'),
    )
    expect(await placeOnPhone('receipt-1')).toBe(place === 'tray' ? 'tray' : shoes)
    await everywhere()
  })

  it.each<[string, () => Promise<unknown>]>([
    ['it', () => personRemovesReceipt('receipt-1')],
    ['its expense', () => personDeletes(shoes)],
  ])('keeps it when the person deleted %s', async (_name, remove) => {
    // #given
    await personAttaches('receipt-1', null)
    const { batch } = await aiLinks('receipt-1', shoes)
    await remove()

    // #then
    expect(await ledger.undo(PERSON, batch)).toEqual(
      keeps('receipt', 'It was deleted later', 'receipt'),
    )
    expect(await placeOnPhone('receipt-1')).toBe('removed')
    await everywhere()
  })

  it('has nothing to do once the batch’s own deletion has erased it', async () => {
    // #given
    await personAttaches('receipt-1', null)
    const { batch } = await aiLinks('receipt-1', shoes)
    await aiDeletes(shoes, { batch })
    daysLater(31)

    // #then
    expect(await ledger.undo(PERSON, batch)).toEqual({
      ...ALL_UNDONE,
      undone: 2,
      receipts_erased: 1,
    })
    expect(await onPhone(shoes)).toMatchObject({ deleted: 0, receipts: null })
    expect(await placeOnPhone('receipt-1')).toBe('removed')
  })
})

describe('undoing the removal of a receipt', () => {
  let shoes: string
  let batch: string

  beforeEach(async () => {
    shoes = await personAdds()
    await personAttaches('receipt-1', shoes)
    ;({ batch } = await aiRemovesReceipt('receipt-1', shoes))
  })

  it('puts it back on its expense, and its file stays', async () => {
    // #given
    expect([await placeOnPhone('receipt-1'), await erasedAt('receipt-1')]).toEqual([
      'removed',
      expect.any(String),
    ])

    // #then
    expect(await ledger.undo(PERSON, batch)).toEqual(ALL_UNDONE)
    expect([await placeOnPhone('receipt-1'), await erasedAt('receipt-1')]).toEqual([shoes, null])
    await everywhere()
  })

  it('puts it in the tray when its expense is gone', async () => {
    // #given
    await personDeletes(shoes)

    // #then
    expect(await ledger.undo(PERSON, batch)).toEqual(ALL_UNDONE)
    expect(await placeOnPhone('receipt-1')).toBe('tray')
    await everywhere()
  })

  it('puts it back on an expense that the same batch deleted afterwards', async () => {
    // #given
    await aiDeletes(shoes, { batch })

    // #then
    expect(await ledger.undo(PERSON, batch)).toEqual({ ...ALL_UNDONE, undone: 2 })
    expect(await onPhone(shoes)).toMatchObject({ deleted: 0, receipts: 'receipt-1' })
    await everywhere()
  })

  it('has nothing to do when it is already back', async () => {
    // #given
    await personChangesReceipt('receipt-1', { deleted_at: null, vendor: 'Corner Cafe' })

    // #then
    expect(await ledger.undo(PERSON, batch)).toEqual(ALL_UNDONE)
    expect([await undoneValues(batch), await placeOnPhone('receipt-1')]).toEqual([[2], shoes])
  })

  it('leaves it when it was put elsewhere and then removed again', async () => {
    // #given
    await personChangesReceipt('receipt-1', { deleted_at: null, expense_key: null })
    await personRemovesReceipt('receipt-1')

    // #then
    expect(await ledger.undo(PERSON, batch)).toEqual(
      keeps('receipt', 'It was deleted later', 'receipt'),
    )
    expect(await placeOnPhone('receipt-1')).toBe('removed')
  })

  it('leaves it when a later batch corrected it, also once the person set that back', async () => {
    // #given
    await personChangesReceipt('receipt-1', { deleted_at: null })
    await aiLinks('receipt-1', shoes, { vendor: 'Corner Cafe' })
    await personChangesReceipt('receipt-1', { vendor: null })
    await personRemovesReceipt('receipt-1')

    // #then
    expect(await ledger.undo(PERSON, batch)).toEqual(
      keeps('receipt', 'It was deleted later', 'receipt'),
    )
    expect(await placeOnPhone('receipt-1')).toBe('removed')
  })

  it.each<[string, () => Promise<unknown>]>([
    ['a later batch', () => aiLinks('receipt-1', shoes, { vendor: 'Corner Cafe' })],
    ['the person', () => personChangesReceipt('receipt-1', { vendor: 'Corner Cafe' })],
  ])(
    'leaves it when it came back, %s corrected it and the person removed it',
    async (_name, correct) => {
      // #given
      await personChangesReceipt('receipt-1', { deleted_at: null })
      await correct()
      await personRemovesReceipt('receipt-1')

      // #then
      expect(await ledger.undo(PERSON, batch)).toEqual(
        keeps('Corner Cafe', 'It was deleted later', 'receipt'),
      )
      expect(await placeOnPhone('receipt-1')).toBe('removed')
      await everywhere()
    },
  )

  it.each([
    [29, 0],
    [31, 1],
  ])('after %i days counts %i erased receipts', async (days, receipts_erased) => {
    // #given
    daysLater(days)

    // #then
    expect(await ledger.undo(PERSON, batch)).toEqual({ ...ALL_UNDONE, receipts_erased })
    expect(await placeOnPhone('receipt-1')).toBe(receipts_erased ? 'removed' : shoes)
  })

  it('has nothing to do for an earlier link of the batch once it is erased', async () => {
    // #given
    await personAttaches('receipt-2', null)
    const linked = await aiLinks('receipt-2', shoes)
    await aiRemovesReceipt('receipt-2', shoes, { batch: linked.batch })
    daysLater(31)

    // #then
    expect(await ledger.undo(PERSON, linked.batch)).toEqual({
      ...ALL_UNDONE,
      undone: 2,
      receipts_erased: 1,
    })
  })
})

describe('a receipt that a later batch changed', () => {
  let shoes: string
  let lunch: string

  beforeEach(async () => {
    shoes = await personAdds()
    lunch = await personAdds({ description: 'Lunch' })
    await personAttaches('receipt-1', null)
  })

  it('stays until that batch is undone, also when the person set it back', async () => {
    // #given
    const first = await aiLinks('receipt-1', shoes)
    const second = await aiLinks('receipt-1', shoes, { vendor: 'Corner Cafe' })
    await personChangesReceipt('receipt-1', { vendor: null })

    // #then
    expect(await ledger.undo(PERSON, first.batch)).toEqual(
      keeps('receipt', 'It was changed later', 'receipt'),
    )
    await personChangesReceipt('receipt-1', { vendor: 'Corner Cafe' })
    expect(await ledger.undo(PERSON, second.batch)).toEqual(ALL_UNDONE)
    expect(await ledger.undo(PERSON, first.batch)).toEqual(ALL_UNDONE)
    expect(await placeOnPhone('receipt-1')).toBe('tray')
    await everywhere()
  })

  it('stays removed until that batch is undone', async () => {
    // #given
    const first = await aiLinks('receipt-1', shoes)
    const second = await aiRemovesReceipt('receipt-1', shoes)

    // #then
    expect(await ledger.undo(PERSON, first.batch)).toEqual(
      keeps('receipt', 'It was deleted later', 'receipt'),
    )
    expect(await ledger.undo(PERSON, second.batch)).toEqual(ALL_UNDONE)
    expect(await placeOnPhone('receipt-1')).toBe(shoes)
    expect(await ledger.undo(PERSON, first.batch)).toEqual(ALL_UNDONE)
    expect(await placeOnPhone('receipt-1')).toBe('tray')
    await everywhere()
  })

  it('stays removed when an earlier batch had removed it too', async () => {
    // #given
    await personChangesReceipt('receipt-1', { expense_key: shoes })
    const first = await aiRemovesReceipt('receipt-1', shoes)
    await personChangesReceipt('receipt-1', { deleted_at: null })
    await aiRemovesReceipt('receipt-1', shoes)

    // #then
    expect(await ledger.undo(PERSON, first.batch)).toEqual(
      keeps('receipt', 'It was deleted later', 'receipt'),
    )
    expect(await placeOnPhone('receipt-1')).toBe('removed')
  })

  it('stays removed when that batch deleted its expense with it', async () => {
    // #given
    await personChangesReceipt('receipt-1', { expense_key: shoes })
    const first = await aiRemovesReceipt('receipt-1', shoes)
    await personChangesReceipt('receipt-1', { deleted_at: null })
    const second = await aiDeletes(shoes)

    // #then
    expect(await ledger.undo(PERSON, first.batch)).toEqual(
      keeps('receipt', 'It was deleted later', 'receipt'),
    )
    expect(await ledger.undo(PERSON, second.batch)).toEqual(ALL_UNDONE)
    expect(await onPhone(shoes)).toMatchObject({ deleted: 0, receipts: 'receipt-1' })
    await everywhere()
  })

  describe('after an earlier batch deleted its expense and the person brought both back', () => {
    let first: string

    beforeEach(async () => {
      await personChangesReceipt('receipt-1', { expense_key: shoes })
      await syncDevice(d1, phone)
      ;({ batch: first } = await aiDeletes(shoes))
      await phoneBringsBack(shoes, {})
      await personChangesReceipt('receipt-1', { deleted_at: null })
    })

    it('stays removed when that batch is undone', async () => {
      // #given
      const second = await aiRemovesReceipt('receipt-1', shoes)

      // #then
      expect(await ledger.undo(PERSON, first)).toEqual(ALL_UNDONE)
      expect(await placeOnPhone('receipt-1')).toBe('removed')
      expect(await ledger.undo(PERSON, second.batch)).toEqual(ALL_UNDONE)
      expect(await placeOnPhone('receipt-1')).toBe(shoes)
      await everywhere()
    })

    it('stays removed from another expense', async () => {
      // #given
      await aiLinks('receipt-1', lunch, { from_expense_id: shoes })
      await personRemovesReceipt('receipt-1')

      // #then
      expect(await ledger.undo(PERSON, first)).toEqual(ALL_UNDONE)
      expect(await placeOnPhone('receipt-1')).toBe('removed')
    })

    it('comes back with its expense when that was deleted once more', async () => {
      // #given
      await aiLinks('receipt-1', shoes, { vendor: 'Corner Cafe' })
      await personDeletes(shoes)

      // #then
      expect(await ledger.undo(PERSON, first)).toEqual(ALL_UNDONE)
      expect(await onPhone(shoes)).toMatchObject({ deleted: 0, receipts: 'receipt-1' })
      await everywhere()
    })
  })
})

describe('a batch with more than one change to an expense', () => {
  it('goes back to the start', async () => {
    // #given
    const id = await personAdds()
    const before = await onPhone(id)
    const { batch } = await aiChanges(id, { amount: '12', tags: ['trip'] })
    await aiChanges(id, { amount: '13', description: 'Boots' }, { batch })
    await aiDeletes(id, { batch })

    // #then
    expect(await ledger.undo(PERSON, batch)).toEqual({ ...ALL_UNDONE, undone: 3 })
    expect(await onPhone(id)).toEqual(before)
    await everywhere()
  })

  it('keeps what the person set by hand, also when an earlier change set the same', async () => {
    // #given
    const id = await personAdds()
    const { batch } = await aiChanges(id, { amount: '12' })
    await aiChanges(id, { amount: '13' }, { batch })
    await personEdits(id, { amount: 1200 })

    // #then: it is listed once.
    expect(await ledger.undo(PERSON, batch)).toEqual(keeps('Shoes', 'It was changed later'))
    expect(await onPhone(id)).toMatchObject({ amount: 1200 })
    expect(await undoneValues(batch)).toEqual([0, 0])
  })
})

describe('a later batch', () => {
  it('keeps its change until it is undone itself, then the rest can be undone', async () => {
    // #given
    const id = await personAdds()
    const first = await aiChanges(id, { amount: '12' })
    const other = await aiAdds(coffee(), { batch: first.batch })
    const second = await aiChanges(id, { description: 'Boots' })

    // #then
    expect(await ledger.undo(PERSON, first.batch)).toEqual({
      ...keeps('Boots', 'It was changed later'),
      undone: 1,
    })
    expect(await onPhone(id)).toMatchObject({ amount: 1200, description: 'Boots' })
    expect(await onPhone(other.id)).toMatchObject({ deleted: 1 })
    expect(await ledger.undo(PERSON, second.batch)).toEqual(ALL_UNDONE)
    expect(await ledger.undo(PERSON, first.batch)).toEqual(ALL_UNDONE)
    expect(await onPhone(id)).toMatchObject({ amount: 9900, description: 'Shoes', tags: 'sport' })
    await everywhere()
  })

  it('protects a value that the person set back to that of this batch', async () => {
    // #given
    const id = await personAdds()
    const first = await aiChanges(id, { amount: '12' })
    const second = await aiChanges(id, { amount: '13' })
    await personEdits(id, { amount: 1200 })

    // #then
    const kept = keeps('Shoes', 'It was changed later')
    expect(await ledger.undo(PERSON, first.batch)).toEqual(kept)
    expect(await ledger.undo(PERSON, second.batch)).toEqual(kept)
    expect(await ledger.undo(PERSON, first.batch)).toEqual(kept)
    expect(await onPhone(id)).toMatchObject({ amount: 1200 })
    await everywhere()
  })

  it('protects an added expense that the person set back to how it was added', async () => {
    // #given
    const { batch, id } = await aiAdds()
    await aiChanges(id, { amount: '6' })
    await personEdits(id, { amount: 450 })

    // #then
    expect(await ledger.undo(PERSON, batch)).toEqual(
      keeps('Coffee at Corner Cafe', 'It was changed later'),
    )
    expect(await onPhone(id)).toMatchObject({ amount: 450, deleted: 0 })
    await everywhere()
  })

  it('that deleted an added expense leaves nothing to undo', async () => {
    // #given
    const { batch, id } = await aiAdds()
    await aiDeletes(id)

    // #then
    expect(await ledger.undo(PERSON, batch)).toEqual(ALL_UNDONE)
    expect(await undoneValues(batch)).toEqual([2])
    expect(await onPhone(id)).toMatchObject({ deleted: 1 })
  })

  it('doesn’t block this one once its change was already gone', async () => {
    // #given
    const id = await personAdds()
    const first = await aiChanges(id, { amount: '12' })
    await syncDevice(d1, phone)
    const second = await aiDeletes(id)
    await phoneBringsBack(id, {})

    // #then
    expect(await ledger.undo(PERSON, first.batch)).toEqual(keeps('Shoes', 'It was changed later'))
    expect(await ledger.undo(PERSON, second.batch)).toEqual(ALL_UNDONE)
    expect(await undoneValues(second.batch)).toEqual([2])
    expect(await ledger.undo(PERSON, first.batch)).toEqual(ALL_UNDONE)
    expect(await onPhone(id)).toMatchObject({ amount: 9900, deleted: 0 })
    await everywhere()
  })

  it('doesn’t count when it came before this batch’s own change', async () => {
    // #given
    const id = await personAdds()
    const first = await aiChanges(id, { amount: '12' })
    await aiChanges(id, { amount: '13' })
    await aiChanges(id, { amount: '14' }, { batch: first.batch })

    // #then: of the first batch, only its own last change can be undone.
    expect(await ledger.undo(PERSON, first.batch)).toEqual({
      ...keeps('Shoes', 'It was changed later'),
      undone: 1,
    })
    expect(await onPhone(id)).toMatchObject({ amount: 1300 })
  })

  it('keeps its own deletion of an expense that had come back', async () => {
    // #given
    const id = await personAdds()
    await syncDevice(d1, phone)
    const first = await aiDeletes(id)
    await phoneBringsBack(id, {})
    const second = await aiDeletes(id)

    // #then
    expect(await ledger.undo(PERSON, first.batch)).toEqual(keeps('Shoes', 'It was deleted later'))
    expect(await onPhone(id)).toMatchObject({ deleted: 1 })
    expect(await ledger.undo(PERSON, second.batch)).toEqual(ALL_UNDONE)
    expect(await ledger.undo(PERSON, first.batch)).toEqual(ALL_UNDONE)
    expect(await onPhone(id)).toMatchObject({ deleted: 0 })
    await everywhere()
  })
})

it('leaves a log that a new copy reads once, also after undoing an import with tags', async () => {
  // #given
  const tagFailure = ['expense_tags create']
  const { batch, id } = await aiAddsCategory()
  await aiAdds(coffee({ category_id: id }), { batch })
  await ledger.undo(PERSON, batch)
  let emptied = 0
  const fresh = createStorage(() => {
    emptied += 1
  })
  const newLedger = new AiLedger(
    { storage: fresh } as unknown as DurableObjectState,
    { DB: d1 } as ConstructorParameters<typeof AiLedger>[1],
  )
  await applyingEveryEntry(() => newLedger.overview(PERSON), tagFailure)
  await syncDevice(d1, laptop, tagFailure)
  await personAdds()

  // #when
  const { expense_count } = await applyingEveryEntry(() => newLedger.overview(PERSON))

  // #then
  expect([expense_count, emptied]).toEqual([1, 0])
})

describe('adding with the same external_id after an undo', () => {
  const item = (overrides: Partial<NewExpense> = {}): NewExpense =>
    coffee({ external_id: 'bank-1', ...overrides })

  const skippedReason = async (): Promise<string | undefined> =>
    (await ledger.addExpenses(PERSON, CONNECTION, [item()], SUMMARY)).skipped[0]?.reason

  it('is refused when the person had deleted it before the undo', async () => {
    // #given
    const { batch, id } = await aiAdds(item())
    await personDeletes(id)
    await ledger.undo(PERSON, batch)

    // #then
    expect(await skippedReason()).toBe('deleted')
  })

  it('is refused when the person had deleted a second addition', async () => {
    // #given
    await ledger.undo(PERSON, (await aiAdds(item())).batch)
    const { batch, id } = await aiAdds(item())
    await personDeletes(id)
    await ledger.undo(PERSON, batch)

    // #then
    expect(await skippedReason()).toBe('deleted')
  })

  it('is refused when the expense went for good with its category', async () => {
    // #given
    const categoryId = await personAddsGroup('categories')
    const { id } = await aiAdds(item({ category_id: categoryId, tags: [] }))
    await personDeletesGroup('categories', categoryId)

    // #then
    expect(await skippedReason()).toBe('deleted')
    expect(await onPhone(id)).toBeUndefined()
  })

  it('works when the undo also deleted its category', async () => {
    // #given
    const { batch, id: categoryId } = await aiAddsCategory()
    const { id } = await aiAdds(item({ category_id: categoryId, tags: [] }), { batch })
    await ledger.undo(PERSON, batch)

    // #when
    const again = await aiAdds(item())

    // #then
    expect(again.id).toBe(id)
    expect(await onPhone(id)).toMatchObject({ category_id: place.categoryId, deleted: 0 })
    await everywhere()
  })
})

describe('AiLedger.undo', () => {
  const refusal = (message: string): object => ({ name: 'InvalidEditError', message })

  it('refuses an unknown batch and another person’s', async () => {
    // #given
    const { batch } = await aiAdds()
    await d1.prepare("UPDATE ai_batches SET user_id = 'person-b'").bind().run()

    // #then
    for (const id of ['unknown', batch]) {
      await expect(ledger.undo(PERSON, id)).rejects.toMatchObject({
        name: 'UnknownBatchError',
        message: 'No batch has this ID',
      })
    }
    expect(await undoneValues(batch)).toEqual([0])
  })

  describe('by the AI itself', () => {
    const OTHER = 'connection-b'
    const REFUSED =
      'This connection didn’t start this batch in the last 24 hours, so it can’t undo it. ' +
      'The person can, in Pancakemaker under Settings, AI activity.'

    beforeEach(() => connect(OTHER))

    it('works for a batch its connection started in the last 24 hours', async () => {
      // #given
      const { batch, id } = await aiAdds()
      hoursLater(23)

      // #then
      expect(await ledger.undoOwn(PERSON, CONNECTION, batch)).toEqual(ALL_UNDONE)
      expect(await onPhone(id)).toMatchObject({ deleted: 1 })
    })

    it('can finish what an earlier undo kept', async () => {
      // #given
      const { batch, id } = await aiAdds()
      await aiAdds(coffee({ amount: '6' }), { batch })
      const later = await aiChanges(id, { amount: '5' })
      await ledger.undoOwn(PERSON, CONNECTION, batch)
      await ledger.undoOwn(PERSON, CONNECTION, later.batch)

      // #then
      expect(await ledger.undoOwn(PERSON, CONNECTION, batch)).toEqual(ALL_UNDONE)
    })

    it.each<[string, string, number]>([
      ['of another connection', OTHER, 0],
      ['that is older than 24 hours', CONNECTION, 25],
    ])('is refused for a batch %s, which the person can still undo', async (_name, by, hours) => {
      // #given
      const { batch } = await aiAdds()
      hoursLater(hours)
      const before = await everythingSaved()

      // #then
      await expect(ledger.undoOwn(PERSON, by, batch)).rejects.toMatchObject(refusal(REFUSED))
      expect(await everythingSaved()).toEqual(before)
      expect(await ledger.undo(PERSON, batch)).toEqual(ALL_UNDONE)
    })

    it('says of an unknown batch and another person’s only that there is none', async () => {
      // #given
      const { batch } = await aiAdds()
      await d1.prepare("UPDATE ai_batches SET user_id = 'person-b'").bind().run()

      // #then
      for (const id of ['unknown', batch]) {
        await expect(ledger.undoOwn(PERSON, CONNECTION, id)).rejects.toMatchObject({
          name: 'UnknownBatchError',
          message: 'No batch has this ID',
        })
      }
    })
  })

  it('refuses a batch older than 90 days', async () => {
    // #given
    const { batch } = await aiAdds()
    daysLater(UNDO_DAYS + 1)

    // #then
    await expect(ledger.undo(PERSON, batch)).rejects.toMatchObject(
      refusal('This batch is older than 90 days, so it can’t be undone'),
    )
  })

  it('refuses a batch with nothing left to undo', async () => {
    // #given
    const { batch } = await aiAdds()
    await ledger.undo(PERSON, batch)

    // #then
    await expect(ledger.undo(PERSON, batch)).rejects.toMatchObject(
      refusal('Nothing in this batch is left to undo'),
    )
  })

  it('saves nothing when every change has to be kept', async () => {
    // #given
    const { batch, id } = await aiAdds()
    await personEdits(id, { amount: 700 })
    const before = await everythingSaved()

    // #when
    const result = await ledger.undo(PERSON, batch)

    // #then
    expect(result).toMatchObject({ undone: 0, kept: [{ id }] })
    expect(await everythingSaved()).toEqual(before)
  })

  it('counts nothing toward the limits of the day', async () => {
    // #given
    const { batch } = await aiAdds()
    const before = await savedToday(d1, PERSON.id, new Date())
    await ledger.undo(PERSON, batch)

    // #then
    expect(before).toEqual({ changes: 1, entries: 3 })
    expect(await savedToday(d1, PERSON.id, new Date())).toEqual(before)
  })

  it('undoes 100 expenses with long descriptions from another device', async () => {
    // #given
    const description = 'a'.repeat(25_000)
    const ids = await onLaptop(async () => {
      const added: string[] = []
      for (let i = 0; i < 100; i += 1) {
        const { id } = await saveNewExpense(laptop.db, PERSON.id, {
          ...place,
          amount: i + 1,
          currency: 'USD',
          date: '2026-10-04',
          description,
        })
        added.push(id)
      }
      return added
    })
    const { expenses } = await ledger.search(PERSON, { limit: 100 })
    const { batch } = await savedBatch(ledger.deleteExpenses(PERSON, CONNECTION, expenses, SUMMARY))

    // #then
    expect(await ledger.undo(PERSON, batch)).toEqual({ ...ALL_UNDONE, undone: 100 })
    expect(await onPhone(ids[99])).toMatchObject({ amount: 100, description, deleted: 0 })
    await everywhere()
  })

  describe('when a device pushes before the undo is saved', () => {
    it('starts again and keeps what the person changed', async () => {
      // #given
      const { batch, id } = await aiAdds()
      const other = await aiAdds(coffee({ amount: '6' }), { batch })
      let saves = 0
      beforeSave = async () => {
        saves += 1
        if (saves === 1) await personEdits(id, { amount: 700 })
      }

      // #when
      const result = await ledger.undo(PERSON, batch)

      // #then
      expect([result.undone, result.kept.map((kept) => kept.id), saves]).toEqual([1, [id], 2])
      expect(await onPhone(id)).toMatchObject({ amount: 700, deleted: 0 })
      expect(await onPhone(other.id)).toMatchObject({ deleted: 1 })
      await everywhere()
    })

    it('gives up after 3 times', async () => {
      // #given
      const { batch } = await aiAdds()
      let saves = 0
      beforeSave = async () => {
        saves += 1
        await personAdds()
      }

      // #then
      await expect(ledger.undo(PERSON, batch)).rejects.toMatchObject(
        refusal('Devices are syncing right now, so nothing was saved. Try again in a minute.'),
      )
      expect([saves, await undoneValues(batch)]).toEqual([3, [0]])
    })
  })

  it('saves the batch, its changes and the log together or not at all', async () => {
    // #given
    const { batch, id } = await aiAdds()
    await d1
      .prepare(
        `CREATE TRIGGER fail BEFORE UPDATE OF undone_at ON ai_batches
         BEGIN SELECT RAISE(ABORT, 'failed'); END`,
      )
      .bind()
      .run()
    const before = await everythingSaved()

    // #then
    await expect(ledger.undo(PERSON, batch)).rejects.toThrow('Something went wrong')
    expect(await everythingSaved()).toEqual(before)
    await d1.prepare('DROP TRIGGER fail').bind().run()
    expect(await ledger.undo(PERSON, batch)).toEqual(ALL_UNDONE)
    expect(await onPhone(id)).toMatchObject({ deleted: 1 })
    expect(await getBatch(d1, PERSON.id, batch, new Date())).toMatchObject({
      undone_at: expect.any(String),
      not_undone: 0,
    })
  })
})
