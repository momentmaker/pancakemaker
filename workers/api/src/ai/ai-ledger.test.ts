import { inspect } from 'node:util'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  editExpense,
  getEditableExpense,
  removeExpense,
  type ExpenseEdit,
} from '@pancakemaker/ledger/expense-actions'
import { deleteGroup } from '@pancakemaker/ledger/group-deletes'
import type { DatabaseRow } from '@pancakemaker/ledger/interface'
import { tagExpense, untagExpense } from '@pancakemaker/ledger/lenses'
import {
  createCategory,
  createPanel,
  logSyncEntry,
  updateCategory,
  updatePanel,
} from '@pancakemaker/ledger/queries'
import { changeReceipt, createReceipt } from '@pancakemaker/ledger/receipts'
import { generateRecurringExpenses } from '@pancakemaker/ledger/recurring-generator'
import { saveNewExpense } from '@pancakemaker/ledger/save-expense'
import { appendToLog, type LogEntry } from '../lib/sync-log.js'
import { createTestD1 } from '../test-d1.js'
import { AiLedger } from './ai-ledger.js'
import { listBatches, listChanges } from './batches.js'
import { addConnection, disconnect, MAX_CHANGES_PER_DAY } from './connections.js'
import type { EditOptions, EditResult, NewExpense } from './edits.js'
import type { ExpenseView } from './reads.js'
import {
  anotherDevice,
  firstDevice,
  nextMoment,
  readWholeLog,
  syncDevice,
  testPerson,
  type TestDevice,
} from './test-device.js'
import { createStorage, expectSameRows, watched, type TestStorage } from './test-ledger.js'

const PERSON = testPerson('a')

let d1: D1Database
let device: TestDevice
let storage: TestStorage
let emptied: number
let beforeRead: () => Promise<void>
let beforeSave: () => Promise<void>
let ledger: AiLedger

beforeEach(async () => {
  d1 = createTestD1().db
  device = await firstDevice(d1, PERSON)
  emptied = 0
  beforeRead = async () => {}
  beforeSave = async () => {}
  storage = createStorage(() => {
    emptied += 1
  })
  ledger = new AiLedger(
    { storage } as unknown as DurableObjectState,
    {
      DB: watched(d1, { beforeRead: () => beforeRead(), beforeSave: () => beforeSave() }),
    } as ConstructorParameters<typeof AiLedger>[1],
  )
})

async function addCoffee(): Promise<void> {
  const [place] = await device.db.query<{ panelId: string; categoryId: string }>(
    `SELECT p.id AS panelId, c.id AS categoryId
     FROM panels p JOIN categories c ON c.route_id = p.route_id
     WHERE p.recurrence_type IS NULL LIMIT 1`,
  )
  await saveNewExpense(device.db, device.userId, {
    ...place,
    amount: 450,
    currency: 'USD',
    date: '2026-10-05',
    description: 'Coffee at Corner Cafe',
  })
  await syncDevice(d1, device)
}

async function addTooLongHistory(): Promise<void> {
  const entries = Array.from(
    { length: 16 },
    (_, index): LogEntry => ({
      id: `long-${index}`,
      table_name: 'tags',
      record_id: `tag-${index}`,
      action: 'create',
      payload: JSON.stringify({ id: `tag-${index}`, name: 'x'.repeat(1_000_000) }),
      local_timestamp: '2026-12-22T00:00:00.000Z',
    }),
  )
  await d1.batch(appendToLog(d1, PERSON.id, entries, '2026-12-22T00:00:00.000Z'))
}

const expenseCount = async (): Promise<number> => (await ledger.overview(PERSON)).expense_count

describe('AiLedger', () => {
  it('runs calls one at a time', async () => {
    // #given
    let running = 0
    let most = 0
    beforeRead = async () => {
      running += 1
      most = Math.max(most, running)
      await new Promise((resolve) => setTimeout(resolve, 5))
      running -= 1
    }

    // #when
    await Promise.all([
      ledger.overview(PERSON),
      ledger.search(PERSON, {}),
      ledger.totals(PERSON, { group_by: 'month' }),
      ledger.trayReceipts(PERSON),
    ])

    // #then
    expect(most).toBe(1)
  })

  it('goes on after a call that failed', async () => {
    // #given
    await addCoffee()
    beforeRead = async () => {
      beforeRead = async () => {}
      throw new Error('D1 is unavailable')
    }

    // #when
    const [first, second] = await Promise.allSettled([expenseCount(), expenseCount()])

    // #then
    expect(first.status).toBe('rejected')
    expect(second).toEqual({ status: 'fulfilled', value: 1 })
  })

  it('passes on the name of an unexpected error but none of its text', async () => {
    // #given
    beforeRead = async () => {
      throw new SyntaxError('Unexpected token in "Coffee at Corner Cafe"')
    }

    // #when
    const error: unknown = await ledger.overview(PERSON).catch((thrown: unknown) => thrown)

    // #then
    expect(error).toMatchObject({ name: 'SyntaxError', message: 'Something went wrong' })
    expect(inspect(error)).not.toContain('Corner Cafe')
  })

  it('passes on the message of an error that is meant for the AI', async () => {
    // #when
    const search = ledger.search(PERSON, { from: 'yesterday' })

    // #then
    await expect(search).rejects.toMatchObject({
      name: 'InvalidFilterError',
      message: 'from must be a date like 2026-01-31',
    })
  })

  it('says that a history is too long to read, and keeps the copy it has', async () => {
    // #given
    await addCoffee()
    await expenseCount()
    await addTooLongHistory()

    // #when
    const overview = ledger.overview(PERSON)

    // #then
    await expect(overview).rejects.toMatchObject({
      name: 'HistoryTooLongError',
      message:
        'This account has more history than an AI connection can read. Nothing was changed. The ' +
        'person can still export their expenses in Pancakemaker, under Settings.',
    })
    expect(emptied).toBe(0)
    expect(storage.sql.exec('SELECT COUNT(*) AS n FROM expenses').toArray()).toEqual([{ n: 1 }])
  })

  it('empties and rebuilds a copy made by another version of the rules', async () => {
    // #given
    await addCoffee()
    await expenseCount()
    storage.sql.exec("UPDATE copy_state SET value = 'older' WHERE key = 'version'")
    storage.sql.exec('DELETE FROM expenses')

    // #when
    const count = await expenseCount()

    // #then
    expect([count, emptied]).toEqual([1, 1])
  })

  it('refuses to rebuild a copy from a history that is too long, and leaves the log alone', async () => {
    // #given
    await addCoffee()
    await expenseCount()
    await addTooLongHistory()
    storage.sql.exec("UPDATE copy_state SET value = 'older' WHERE key = 'version'")
    const log = await readWholeLog(d1, PERSON)

    // #when
    const overview = ledger.overview(PERSON)

    // #then
    await expect(overview).rejects.toMatchObject({ name: 'HistoryTooLongError' })
    expect(emptied).toBe(1)
    expect(await readWholeLog(d1, PERSON)).toEqual(log)
  })

  it('keeps the copy between calls when it is up to date', async () => {
    // #when
    await expenseCount()
    await addCoffee()

    // #then
    expect([await expenseCount(), emptied]).toEqual([1, 0])
  })
})

describe('editing', () => {
  const CONNECTION = 'connection-a'
  const SUMMARY: EditOptions = { summary: 'Add October from a bank export' }
  const D1_TABLES = ['sync_log', 'ai_batches', 'ai_batch_changes', 'ai_usage', 'receipt_files']

  let place: { categoryId: string; panelId: string; monthlyPanelId: string }
  let phone: TestDevice

  beforeEach(async () => {
    await connect(CONNECTION, PERSON.id)
    ;[place] = await device.db.query<typeof place>(
      `SELECT c.id AS categoryId, p.id AS panelId,
              (SELECT id FROM panels WHERE route_id = r.id AND recurrence_type = 'monthly')
                AS monthlyPanelId
       FROM routes r JOIN categories c ON c.route_id = r.id
       JOIN panels p ON p.route_id = r.id AND p.is_default = 1
       WHERE r.type = 'personal' ORDER BY c.sort_order LIMIT 1`,
    )
    phone = await anotherDevice(d1, PERSON)
  })

  function connect(id: string, userId: string): Promise<void> {
    return addConnection(d1, {
      id,
      userId,
      clientId: `client-of-${id}`,
      clientName: 'Example AI',
      redirectHost: 'ai.example.com',
      access: 'edit',
      now: new Date(),
    })
  }

  const coffee = (overrides: Partial<NewExpense> = {}): NewExpense => ({
    date: '2026-10-05',
    amount: '4.50',
    currency: 'USD',
    category_id: place.categoryId,
    description: 'Coffee at Corner Cafe',
    tags: ['work'],
    ...overrides,
  })

  const add = (items: NewExpense[], options: EditOptions = SUMMARY): Promise<EditResult> =>
    ledger.addExpenses(PERSON, CONNECTION, items, options)

  async function addedExpense(overrides: Partial<NewExpense> = {}): Promise<ExpenseView> {
    const { changes } = await add([coffee(overrides)])
    return found(changes[0].id!)
  }

  async function found(id: string): Promise<ExpenseView> {
    const { expenses } = await ledger.search(PERSON, { limit: 100 })
    return expenses.find((expense) => expense.id === id)!
  }

  async function savedInD1(): Promise<Record<string, unknown>> {
    const tables: Record<string, unknown> = {}
    for (const table of D1_TABLES) {
      tables[table] = (await d1.prepare(`SELECT * FROM ${table}`).bind().all()).results
    }
    return tables
  }

  async function everything(): Promise<Record<string, unknown>> {
    const tables = await savedInD1()
    const copied = storage.sql
      .exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
      .toArray() as { name: string }[]
    for (const { name } of copied) {
      tables[`copy of ${name}`] = storage.sql.exec(`SELECT * FROM ${name}`).toArray()
    }
    return tables
  }

  async function onPhone(id: string): Promise<DatabaseRow> {
    await syncDevice(d1, phone)
    const [row] = await phone.db.query(
      `SELECT e.date, e.amount, e.currency, e.description, e.deleted_at IS NOT NULL AS deleted,
              (SELECT GROUP_CONCAT(name) FROM (
                 SELECT t.name FROM expense_tags et JOIN tags t ON t.id = et.tag_id
                 WHERE et.expense_id = e.id ORDER BY t.name)) AS tags
       FROM expenses e WHERE e.id = ?`,
      [id],
    )
    return row
  }

  const expectSameRowsEverywhere = (): Promise<void> =>
    expectSameRows(d1, PERSON, [device, phone], { ledger, storage })

  async function editOnDevice(id: string, values: Partial<ExpenseEdit>): Promise<void> {
    await syncDevice(d1, device)
    const live = (await getEditableExpense(device.db, device.userId, id))!
    await editExpense(device.db, device.userId, live, {
      amount: live.amount,
      date: live.date,
      description: live.description ?? '',
      panelId: live.panel_id,
      categoryId: live.category_id,
      ...values,
    })
    await syncDevice(d1, device)
  }

  const pushSomething = async (): Promise<void> => {
    await saveNewExpense(device.db, device.userId, {
      panelId: place.panelId,
      categoryId: place.categoryId,
      amount: 9900,
      currency: 'USD',
      date: '2026-10-05',
      description: 'Shoes',
    })
    await syncDevice(d1, device)
  }

  describe('each edit reaches another device, and its preview shows the same without saving', () => {
    async function previewed(
      edit: (options: EditOptions) => Promise<EditResult>,
    ): Promise<EditResult> {
      await ledger.overview(PERSON)
      const before = await everything()
      const preview = await edit({ preview: true })
      expect(await everything()).toEqual(before)
      const saved = await edit(SUMMARY)
      expect([preview.status, preview.batch]).toEqual(['preview', null])
      expect(preview.changes).toEqual(
        saved.changes.map((change) => ({
          ...change,
          id: change.kind === 'added' ? null : change.id,
          version: null,
        })),
      )
      expect(saved).toMatchObject({
        status: 'saved',
        batch: expect.any(String),
        skipped: [],
        possible_duplicates: [],
        problems: [],
      })
      const { batches } = await listBatches(d1, PERSON.id, { now: new Date() })
      expect(batches[0]).toMatchObject({
        id: saved.batch,
        app: 'Example AI',
        summary: SUMMARY.summary,
        changes: saved.changes.length,
      })
      return saved
    }

    it('adding', async () => {
      // #when
      const { changes } = await previewed((options) =>
        add([coffee(), coffee({ external_id: 'bank-1', amount: '1200', tags: [] })], options),
      )

      // #then
      expect(await onPhone(changes[0].id!)).toEqual({
        date: '2026-10-05',
        amount: 450,
        currency: 'USD',
        description: 'Coffee at Corner Cafe',
        deleted: 0,
        tags: 'work',
      })
      expect(await onPhone(changes[1].id!)).toMatchObject({ amount: 120000, tags: null })
      expect((await found(changes[0].id!)).version).toBe(changes[0].version)
      await expectSameRowsEverywhere()
    })

    it('changing', async () => {
      // #given
      const { id, version } = await addedExpense()
      await nextMoment()

      // #when
      const { changes } = await previewed((options) =>
        ledger.updateExpenses(
          PERSON,
          CONNECTION,
          [{ id, version, amount: '5.25', description: 'Tea', tags: ['trip'] }],
          options,
        ),
      )

      // #then
      expect(await onPhone(id)).toMatchObject({ amount: 525, description: 'Tea', tags: 'trip' })
      expect(changes[0].version).not.toBe(version)
      expect((await found(id)).version).toBe(changes[0].version)
      await expectSameRowsEverywhere()
    })

    it('deleting, with the receipts', async () => {
      // #given
      const { id } = await addedExpense()
      await syncDevice(d1, device)
      await createReceipt(device.db, device.userId, {
        id: 'receipt-1',
        expenseKey: id,
        contentType: 'image/jpeg',
        byteSize: 100,
      })
      await syncDevice(d1, device)
      await d1
        .prepare(
          `INSERT INTO receipt_files (id, user_id, content_type, byte_size, created_at)
           VALUES ('receipt-1', ?, 'image/jpeg', 100, '2026-10-05T10:00:00.000Z')`,
        )
        .bind(PERSON.id)
        .run()
      const expense = await found(id)

      // #when
      await previewed((options) => ledger.deleteExpenses(PERSON, CONNECTION, [expense], options))

      // #then
      expect(await onPhone(expense.id)).toMatchObject({ deleted: 1 })
      const [receipt] = await phone.db.query('SELECT deleted_at FROM receipts')
      const file = await d1.prepare('SELECT deleted_at FROM receipt_files').bind().first()
      expect([receipt.deleted_at, file?.deleted_at]).toEqual([
        expect.any(String),
        expect.any(String),
      ])
    })

    it('adding a category', async () => {
      // #when
      const { changes } = await previewed((options) =>
        ledger.createCategory(PERSON, CONNECTION, { route: 'business', name: 'Cafes' }, options),
      )

      // #then
      await syncDevice(d1, phone)
      expect(
        await phone.db.query('SELECT name, color FROM categories WHERE id = ?', [changes[0].id]),
      ).toEqual([{ name: 'Cafes', color: changes[0].after?.color }])
      await expectSameRowsEverywhere()
    })
  })

  it('stores the snapshots of a change in the order of the items', async () => {
    // #given
    const { id, version } = await addedExpense()

    // #when
    const { batch } = await ledger.updateExpenses(
      PERSON,
      CONNECTION,
      [{ id, version, amount: '5.25' }],
      SUMMARY,
    )

    // #then
    expect((await listChanges(d1, PERSON.id, batch!, {})).changes).toMatchObject([
      { table: 'expenses', id, before: { amount: 450 }, after: { amount: 525, tags: ['work'] } },
    ])
  })

  it('logs nothing when there is nothing to change', async () => {
    // #given
    const { id, version } = await addedExpense()
    const before = await everything()

    // #when
    const result = await ledger.updateExpenses(
      PERSON,
      CONNECTION,
      [{ id, version, amount: '4.50' }],
      SUMMARY,
    )

    // #then
    expect(result).toEqual({
      status: 'nothing_saved',
      batch: null,
      changes: [],
      skipped: [{ item: 0, id, reason: 'no_change' }],
      possible_duplicates: [],
      problems: [],
    })
    expect(await everything()).toEqual(before)
  })

  it('saves nothing when one of three items is wrong', async () => {
    // #given
    await ledger.overview(PERSON)
    const before = await everything()

    // #when
    const result = await add([coffee(), coffee({ amount: '0' }), coffee()])

    // #then
    expect([result.status, result.changes]).toEqual(['nothing_saved', []])
    expect(result.problems.map((problem) => problem.item)).toEqual([1])
    expect(await everything()).toEqual(before)
  })

  it('edits one charge of a series on every device', async () => {
    // #given
    await saveNewExpense(device.db, device.userId, {
      panelId: place.monthlyPanelId,
      categoryId: place.categoryId,
      amount: 5000,
      currency: 'USD',
      date: '2026-08-05',
      isRecurring: true,
      recurrenceType: 'monthly',
      recurrenceDay: 5,
    })
    await generateRecurringExpenses(device.db, '2026-10-20')
    await syncDevice(d1, device)
    await nextMoment()
    const { expenses } = await ledger.search(PERSON, {})
    const [october, september] = expenses

    // #when
    await ledger.updateExpenses(
      PERSON,
      CONNECTION,
      [{ id: september.id, version: september.version, amount: '73' }],
      SUMMARY,
    )
    await ledger.deleteExpenses(PERSON, CONNECTION, [october], SUMMARY)

    // #then
    expect(await onPhone(september.id)).toMatchObject({ amount: 7300, deleted: 0 })
    expect(await onPhone(october.id)).toMatchObject({ deleted: 1 })
    await expectSameRowsEverywhere()
  })

  describe('external_id', () => {
    const item = (overrides: Partial<NewExpense> = {}): NewExpense =>
      coffee({ external_id: 'bank-1', ...overrides })

    it('adds an expense once', async () => {
      // #given
      const { changes } = await add([item()])

      // #then
      expect(await add([item()])).toMatchObject({
        status: 'nothing_saved',
        skipped: [{ item: 0, id: changes[0].id, reason: 'already_added' }],
      })
    })

    it('doesn’t add an expense that the person deleted', async () => {
      // #given
      const { changes } = await add([item()])
      await syncDevice(d1, device)
      const live = await getEditableExpense(device.db, device.userId, changes[0].id!)
      await removeExpense(device.db, device.userId, live!)
      await syncDevice(d1, device)

      // #then
      expect((await add([item()])).skipped[0].reason).toBe('deleted')
    })

    it('doesn’t add an expense that the AI deleted', async () => {
      // #given
      const { changes } = await add([item()])
      await ledger.deleteExpenses(PERSON, CONNECTION, [await found(changes[0].id!)], SUMMARY)

      // #then
      expect((await add([item()])).skipped).toEqual([
        { item: 0, id: changes[0].id, reason: 'deleted' },
      ])
    })

    it('adds an expense again after an undo, with only its new tags', async () => {
      // #given
      const { batch, changes } = await add([item({ tags: ['old', 'work'] })])
      await ledger.undo(PERSON, batch!)

      // #when
      const again = await add([item({ amount: '6.00', description: 'Tea', tags: ['work'] })])

      // #then
      expect([again.status, again.changes[0].id]).toEqual(['saved', changes[0].id])
      expect(await onPhone(changes[0].id!)).toMatchObject({
        amount: 600,
        description: 'Tea',
        deleted: 0,
        tags: 'work',
      })
      expect((await add([item()])).skipped[0].reason).toBe('already_added')
      await expectSameRowsEverywhere()
    })
  })

  describe('an expense that was deleted, under another external_id', () => {
    const item = (external_id: string): NewExpense => coffee({ external_id })

    async function personDeletes(id: string): Promise<void> {
      await syncDevice(d1, device)
      const live = await getEditableExpense(device.db, device.userId, id)
      await removeExpense(device.db, device.userId, live!)
      await syncDevice(d1, device)
    }

    const asksAbout = (id: string): object => ({
      status: 'nothing_saved',
      possible_duplicates: [{ item: 0, existing: [{ id, deleted: true }] }],
    })

    it.each<[string, (id: string) => Promise<unknown>]>([
      ['the person', personDeletes],
      [
        'the AI',
        async (id) => ledger.deleteExpenses(PERSON, CONNECTION, [await found(id)], SUMMARY),
      ],
    ])('is a possible duplicate when %s deleted it', async (_name, deletes) => {
      // #given
      const { changes } = await add([item('october-1')])
      await deletes(changes[0].id!)

      // #then
      expect(await add([item('statement-1')])).toMatchObject(asksAbout(changes[0].id!))
      expect((await add([{ ...item('statement-1'), allow_duplicate: true }])).status).toBe('saved')
    })

    it('is a possible duplicate when the person deleted it before an undo', async () => {
      // #given
      const { batch, changes } = await add([item('october-1')])
      await personDeletes(changes[0].id!)
      await ledger.undo(PERSON, batch!)

      // #then
      expect(await add([item('statement-1')])).toMatchObject(asksAbout(changes[0].id!))
    })

    it('is added without asking after an undo', async () => {
      // #given
      const { batch } = await add([item('october-1'), coffee()])
      await ledger.undo(PERSON, batch!)

      // #when
      const again = await add([item('statement-1'), coffee()])

      // #then
      expect([again.status, again.changes.length]).toEqual(['saved', 2])
    })
  })

  describe('the version of an expense', () => {
    async function onDevice(work: () => Promise<unknown>): Promise<void> {
      await syncDevice(d1, device)
      await work()
      await syncDevice(d1, device)
    }

    const addReceipt = (id: string, expenseKey: string): Promise<boolean> =>
      createReceipt(device.db, device.userId, {
        id,
        expenseKey,
        contentType: 'image/jpeg',
        byteSize: 100,
      })

    async function addGroup(table: 'categories' | 'panels'): Promise<string> {
      const [{ route_id }] = await device.db.query<{ route_id: string }>(
        'SELECT route_id FROM panels WHERE id = ?',
        [place.panelId],
      )
      const group =
        table === 'panels'
          ? await createPanel(device.db, route_id, 'Wallet', 'USD', 9)
          : await createCategory(device.db, route_id, 'Cafes', '#38bdf8', 20)
      await logSyncEntry(device.db, device.userId, table, group.id, 'create', { ...group })
      await syncDevice(d1, device)
      return group.id
    }

    async function expectNewVersion(old: ExpenseView): Promise<void> {
      const updated = await ledger.updateExpenses(
        PERSON,
        CONNECTION,
        [{ id: old.id, version: old.version, amount: '9.00' }],
        SUMMARY,
      )
      const refused = await ledger.deleteExpenses(PERSON, CONNECTION, [old], SUMMARY)
      const { current } = refused.problems[0]
      expect(updated.problems).toEqual(refused.problems)
      expect(refused.problems).toEqual([
        {
          item: 0,
          message:
            'This expense changed since you read it. Look at current, and use its version if the change is still right',
          current: await found(old.id),
        },
      ])
      expect(current?.version).not.toBe(old.version)
      const deleted = await ledger.deleteExpenses(PERSON, CONNECTION, [current!], SUMMARY)
      expect(deleted.status).toBe('saved')
    }

    it('is another one after the person attaches or removes a receipt', async () => {
      // #given
      const [first, second] = [await addedExpense(), await addedExpense({ amount: '7.00' })]
      await onDevice(() => addReceipt('receipt-2', second.id))
      const withReceipt = await found(second.id)

      // #when
      await onDevice(async () => {
        await addReceipt('receipt-1', first.id)
        await changeReceipt(device.db, device.userId, 'receipt-2', { expense_key: null })
      })

      // #then
      await expectNewVersion(first)
      await expectNewVersion(withReceipt)
    })

    it('is another one after the person changes the tags', async () => {
      // #given
      const [first, second] = [await addedExpense(), await addedExpense({ amount: '7.00' })]

      // #when
      await onDevice(async () => {
        await tagExpense(device.db, device.userId, first.id, ['trip'])
        await untagExpense(device.db, device.userId, second.id, 'work')
      })

      // #then
      await expectNewVersion(first)
      await expectNewVersion(second)
    })

    it('is another one after its category is deleted and it moves', async () => {
      // #given
      const categoryId = await addGroup('categories')
      const expense = await addedExpense({ category_id: categoryId })

      // #when
      await onDevice(() =>
        deleteGroup(device.db, device.userId, 'categories', categoryId, place.categoryId),
      )

      // #then
      await expectNewVersion(expense)
    })

    it('is another one after its panel is deleted and it moves', async () => {
      // #given
      const panelId = await addGroup('panels')
      const expense = await addedExpense({ panel_id: panelId })

      // #when
      await onDevice(() => deleteGroup(device.db, device.userId, 'panels', panelId, place.panelId))

      // #then
      await expectNewVersion(expense)
    })

    it('stays the same when its category or panel is renamed', async () => {
      // #given
      const { id, version } = await addedExpense()

      // #when
      await onDevice(async () => {
        const category = await updateCategory(device.db, place.categoryId, { name: 'Wellness' })
        const panel = await updatePanel(device.db, place.panelId, { name: 'Every day' })
        for (const [table, row] of [
          ['categories', category!],
          ['panels', panel!],
        ] as const) {
          await logSyncEntry(device.db, device.userId, table, row.id, 'update', { ...row })
        }
      })

      // #then
      expect(await found(id)).toMatchObject({ category: 'Wellness', panel: 'Every day', version })
    })

    it('that a save returns works in the next call', async () => {
      // #given
      const added = (await add([coffee({ external_id: 'bank-1' })])).changes[0]
      const ref = { id: added.id!, version: added.version! }

      // #when
      const changed = await ledger.updateExpenses(
        PERSON,
        CONNECTION,
        [{ ...ref, amount: '5.25', tags: ['Trip', 'cafe'] }],
        SUMMARY,
      )
      const { id, version } = changed.changes[0]
      const deleted = await ledger.deleteExpenses(
        PERSON,
        CONNECTION,
        [{ id: id!, version: version! }],
        SUMMARY,
      )

      // #then
      expect([changed.status, deleted.status]).toEqual(['saved', 'saved'])
    })
  })

  describe('a batch', () => {
    it('goes on with the ID it returned, without a summary', async () => {
      // #given
      const first = await add([coffee()])

      // #when
      const second = await add([coffee()], { batch: first.batch!, summary: 'a'.repeat(300) })

      // #then: an equal expense of the same batch isn't a possible duplicate.
      expect([second.status, second.batch]).toEqual(['saved', first.batch])
      const { batches } = await listBatches(d1, PERSON.id, { now: new Date() })
      expect(batches.map((batch) => [batch.summary, batch.changes])).toEqual([[SUMMARY.summary, 2]])
    })

    it('shows an equal expense of another batch as a possible duplicate', async () => {
      // #given
      const { changes } = await add([coffee()])

      // #when
      const result = await add([coffee()])

      // #then
      expect(result).toMatchObject({
        status: 'nothing_saved',
        batch: null,
        possible_duplicates: [{ item: 0, existing: [{ id: changes[0].id }] }],
      })
    })

    it('leaves its own expenses out of the duplicates in a preview too', async () => {
      // #given
      const { batch } = await add([coffee()])

      // #then
      expect((await add([coffee()], { batch: batch!, preview: true })).status).toBe('preview')
    })

    it.each<[string, EditOptions]>([
      ['no summary', {}],
      ['an empty summary', { summary: '  ' }],
      ['a summary of 201 characters', { summary: 'a'.repeat(201) }],
    ])('needs a summary to start: %s', async (_name, options) => {
      // #then
      await expect(add([coffee()], options)).rejects.toMatchObject({
        name: 'InvalidEditError',
        message: 'A new batch needs a summary of 1 to 200 characters',
      })
    })

    it.each<[string, boolean]>([
      ['saving', false],
      ['a preview', true],
    ])('has to be this connection’s when %s', async (_name, preview) => {
      // #given
      await connect('connection-2', PERSON.id)
      const { batch } = await add([coffee()])

      // #when
      const other = ledger.addExpenses(PERSON, 'connection-2', [coffee()], {
        batch: batch!,
        preview,
      })

      // #then
      await expect(other).rejects.toMatchObject({
        name: 'InvalidEditError',
        message:
          'This batch can’t be continued. Leave out batch and give a summary to start a new one.',
      })
    })

    it('holds at most 1,000 changes', async () => {
      // #given
      const { batch } = await add([coffee()])
      await d1
        .prepare(
          `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 998)
           INSERT INTO ai_batch_changes (batch_id, table_name, record_id)
           SELECT ?, 'categories', 'category-' || i FROM n`,
        )
        .bind(batch)
        .run()

      // #then
      await expect(add([coffee(), coffee()], { batch: batch! })).rejects.toMatchObject({
        name: 'InvalidEditError',
        message:
          'This batch would hold more than 1,000 changes. Nothing was saved. Start a new one with a summary.',
      })
      expect((await add([coffee()], { batch: batch! })).status).toBe('saved')
    })
  })

  describe('the number of log entries', () => {
    const WHAT_COUNTS =
      'An expense counts as one, each tag put on it or taken off as one, a new tag as one more, and each receipt attached, changed or removed as one.'
    const batchLimit = {
      name: 'InvalidEditError',
      message: `This batch would hold more than 5,000 log entries. Nothing was saved. ${WHAT_COUNTS} Use fewer tags or items, or start a new batch with a summary.`,
    }
    const callLimit = {
      name: 'InvalidEditError',
      message: `This batch would hold more than 5,000 log entries. Nothing was saved. ${WHAT_COUNTS} Use fewer tags or items.`,
    }
    const entriesOf = (table: 'ai_batches' | 'ai_usage'): Promise<{ entries: number } | null> =>
      d1.prepare(`SELECT entries FROM ${table}`).bind().first<{ entries: number }>()

    it('is counted for the batch and the day, without those of an undo', async () => {
      // #given
      const { batch } = await add([coffee()])
      await add([coffee({ tags: ['work', 'trip'] })], { batch: batch! })
      await ledger.undo(PERSON, batch!)

      // #then: an expense, a new tag and its link, then an expense, a new tag and two links.
      expect([await entriesOf('ai_batches'), await entriesOf('ai_usage')]).toEqual([
        { entries: 7 },
        { entries: 7 },
      ])
    })

    it('is at most 5,000 in a batch, in a preview too', async () => {
      // #given
      const { batch } = await add([coffee()])
      await d1.prepare('UPDATE ai_batches SET entries = 4998').bind().run()
      const options = { batch: batch! }
      const withNewTag = coffee({ tags: ['trip'] })

      // #then
      await expect(add([withNewTag], options)).rejects.toMatchObject(batchLimit)
      await expect(add([withNewTag], { ...options, preview: true })).rejects.toMatchObject(
        batchLimit,
      )
      expect((await add([coffee()], options)).status).toBe('saved')
      expect(await entriesOf('ai_batches')).toEqual({ entries: 5000 })
    })

    it('is at most 5,000 in one call, which a new batch wouldn’t change', async () => {
      // #given
      const tags = (name: string, item: number): string[] =>
        Array.from({ length: 20 }, (_, tag) => `${name}-${item}-${tag}`)
      const { batch, changes } = await add(
        Array.from({ length: 100 }, (_, item) => coffee({ tags: tags('old', item) })),
      )
      const items = changes.map(({ id, version }, item) => ({
        id: id!,
        version: version!,
        tags: tags('new', item),
      }))
      const before = await savedInD1()

      // #then
      for (const options of [SUMMARY, { preview: true }, { batch: batch! }]) {
        await expect(
          ledger.updateExpenses(PERSON, CONNECTION, items, options),
        ).rejects.toMatchObject(callLimit)
      }
      expect(await savedInD1()).toEqual(before)
    })

    it('is at most 10,000 a day, in a preview too', async () => {
      // #given
      vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-31T10:00:00.000Z') })
      await d1
        .prepare(
          "INSERT INTO ai_usage (user_id, day, calls, entries) VALUES (?, '2026-12-31', 1, 9998)",
        )
        .bind(PERSON.id)
        .run()

      try {
        // #then
        for (const options of [SUMMARY, { preview: true }]) {
          await expect(add([coffee()], options)).rejects.toMatchObject({
            name: 'InvalidEditError',
            message: `Today’s limit of 10,000 log entries would be passed. Nothing was saved. ${WHAT_COUNTS} Use fewer tags or items, or go on after it resets at 2027-01-01T00:00:00Z.`,
          })
        }
        expect((await add([coffee({ tags: [] })])).status).toBe('saved')
      } finally {
        vi.useRealTimers()
      }
    })
  })

  it('stops at 2,000 changes a day', async () => {
    // #given
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-31T10:00:00.000Z') })
    await d1
      .prepare("INSERT INTO ai_usage (user_id, day, calls, changes) VALUES (?, '2026-12-31', 1, ?)")
      .bind(PERSON.id, MAX_CHANGES_PER_DAY - 1)
      .run()

    try {
      // #then
      await expect(add([coffee(), coffee()])).rejects.toMatchObject({
        name: 'InvalidEditError',
        message:
          'Today’s limit of 2,000 changes would be passed. Nothing was saved. It resets at 2027-01-01T00:00:00Z.',
      })
      expect((await add([coffee()])).status).toBe('saved')
    } finally {
      vi.useRealTimers()
    }
  })

  it('tells the AI to sync first before anything about the items', async () => {
    // #given
    const stranger = testPerson('b')
    storage = createStorage()
    const empty = new AiLedger(
      { storage } as unknown as DurableObjectState,
      { DB: d1 } as ConstructorParameters<typeof AiLedger>[1],
    )

    // #then
    await expect(empty.addExpenses(stranger, CONNECTION, [], {})).rejects.toMatchObject({
      name: 'NothingSyncedError',
    })
  })

  describe('when a device pushes before the change is saved', () => {
    it('starts again and keeps the device’s change', async () => {
      // #given
      const { id, version } = await addedExpense()
      await nextMoment()
      let saves = 0
      beforeSave = async () => {
        saves += 1
        if (saves === 1) await pushSomething()
      }

      // #when
      const result = await ledger.updateExpenses(
        PERSON,
        CONNECTION,
        [{ id, version, amount: '5.25' }],
        SUMMARY,
      )

      // #then
      expect([result.status, saves]).toEqual(['saved', 2])
      expect(await expenseCount()).toBe(2)
      await expectSameRowsEverywhere()
    })

    it('refuses an expense that the device changed', async () => {
      // #given
      const { id, version } = await addedExpense()
      await nextMoment()
      beforeSave = async () => {
        beforeSave = async () => {}
        await editOnDevice(id, { amount: 700 })
      }

      // #when
      const result = await ledger.updateExpenses(
        PERSON,
        CONNECTION,
        [{ id, version, amount: '5.25' }],
        SUMMARY,
      )

      // #then
      expect(result.problems).toMatchObject([{ item: 0, current: { amount: '7.00' } }])
      expect(await onPhone(id)).toMatchObject({ amount: 700 })
    })

    it('gives up after 3 times', async () => {
      // #given
      let saves = 0
      beforeSave = async () => {
        saves += 1
        await pushSomething()
      }

      // #then
      await expect(add([coffee()])).rejects.toMatchObject({
        name: 'InvalidEditError',
        message: 'Devices are syncing right now, so nothing was saved. Try again in a minute.',
      })
      expect(saves).toBe(3)
      expect((await listBatches(d1, PERSON.id, { now: new Date() })).batches).toEqual([])
    })
  })

  describe.each<[string, () => Promise<unknown>]>([
    ['the person disconnects', () => disconnect(d1, PERSON.id, CONNECTION, new Date())],
    [
      'the connection may only read',
      () => d1.prepare("UPDATE ai_connections SET access = 'read'").bind().run(),
    ],
  ])('once %s', (_name, end) => {
    const ENDED = {
      name: 'EditingEndedError',
      message:
        'This connection can’t edit any more, so nothing was saved. The person has to connect the app again in Pancakemaker, under Settings, before it can.',
    }

    it.each<[string, EditOptions]>([
      ['saves nothing', SUMMARY],
      ['previews nothing', { preview: true }],
    ])('%s for a call that was already waiting', async (_what, options) => {
      // #given
      const before = await savedInD1()
      let saves = 0
      beforeSave = async () => void (saves += 1)
      beforeRead = async () => void (await end())

      // #then
      await expect(add([coffee()], options)).rejects.toMatchObject(ENDED)
      expect([await savedInD1(), saves]).toEqual([before, 0])
    })

    it.each<[string, () => Promise<EditOptions>]>([
      ['a new batch', async () => SUMMARY],
      ['an open batch', async () => ({ batch: (await add([coffee()])).batch! })],
    ])('saves nothing that was about to be saved in %s', async (_what, optionsFor) => {
      // #given
      const options = await optionsFor()
      let before: unknown
      beforeSave = async () => {
        await end()
        before = await savedInD1()
      }

      // #then
      await expect(add([coffee({ amount: '6' })], options)).rejects.toMatchObject(ENDED)
      expect(await savedInD1()).toEqual(before)
    })

    it('undoes nothing for the AI, before or during the save, but still does for the person', async () => {
      // #given
      const { batch } = await add([coffee()])
      beforeSave = async () => void (await end())
      const during = ledger.undoOwn(PERSON, CONNECTION, batch!)

      // #then
      await expect(during).rejects.toMatchObject(ENDED)
      beforeSave = async () => {}
      await expect(ledger.undoOwn(PERSON, CONNECTION, batch!)).rejects.toMatchObject(ENDED)
      expect(await expenseCount()).toBe(1)
      expect(await ledger.undo(PERSON, batch!)).toMatchObject({ undone: 1 })
      expect(await expenseCount()).toBe(0)
    })

    it('tells the AI so before anything about the batch', async () => {
      // #given
      const { batch } = await add([coffee()])
      await ledger.undo(PERSON, batch!)
      await end()

      // #then
      await expect(ledger.undoOwn(PERSON, CONNECTION, batch!)).rejects.toMatchObject(ENDED)
    })
  })

  it('doesn’t try a failed save again, and goes on with the next call', async () => {
    // #given
    let saves = 0
    beforeSave = async () => {
      saves += 1
      throw new Error('D1 failed on "Coffee at Corner Cafe"')
    }

    // #when
    const error: unknown = await add([coffee()]).catch((thrown: unknown) => thrown)

    // #then
    expect(error).toMatchObject({ name: 'Error', message: 'Something went wrong' })
    expect(inspect(error)).not.toContain('Corner Cafe')
    expect([saves, await expenseCount()]).toEqual([1, 0])
    beforeSave = async () => {}
    expect((await add([coffee()])).status).toBe('saved')
  })

  it('runs two edits at once one after the other', async () => {
    // #when
    const results = await Promise.all([
      add([coffee({ external_id: 'bank-1' })]),
      add([coffee({ external_id: 'bank-1' })]),
    ])

    // #then
    expect(results.map((result) => result.status)).toEqual(['saved', 'nothing_saved'])
  })

  it('saves 100 items with 20 tags each', async () => {
    // #given
    const items = Array.from({ length: 100 }, (_, index) =>
      coffee({
        external_id: `bank-${index}`,
        tags: Array.from({ length: 20 }, (_, tag) => `tag-${index}-${tag}`),
      }),
    )

    // #when
    const { status } = await add(items)

    // #then
    expect([status, await expenseCount()]).toEqual(['saved', 100])
    expect((await add(items)).skipped).toHaveLength(100)
  })
})
