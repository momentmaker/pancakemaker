import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  getEditableExpense,
  removeExpense,
  removeRecurringSeries,
} from '@pancakemaker/ledger/expense-actions'
import { expenseOccurrenceKey } from '@pancakemaker/ledger/expense-key'
import { deleteGroup, type GroupTable } from '@pancakemaker/ledger/group-deletes'
import {
  createCategory,
  createPanel,
  logSyncEntry,
  type ExpenseRow,
} from '@pancakemaker/ledger/queries'
import {
  changeReceipt,
  createReceipt,
  getExpenseReceipts,
  getReceipt,
  getUnlinkedReceipts,
} from '@pancakemaker/ledger/receipts'
import { generateRecurringExpenses } from '@pancakemaker/ledger/recurring-generator'
import { saveNewExpense } from '@pancakemaker/ledger/save-expense'
import { createBackup, restoreBackup } from '../db/backup.js'
import { installFakeSyncServer, type FakeSyncServer } from './test-sync-server.js'
import {
  changeOccurrence,
  deviceWithSeries,
  nextMoment,
  occurrence,
  setUpFakeServer,
  signedInDevice,
  sync,
  TODAY,
  USER,
  type Device,
} from './test-devices.js'

const RECEIPT = '11111111-1111-4111-8111-111111111111'
const OWN_RECEIPT = '22222222-2222-4222-8222-222222222222'
const JANUARY = '2027-01-22'

let server: FakeSyncServer

beforeEach(() => {
  server = setUpFakeServer()
})

afterEach(() => {
  vi.restoreAllMocks()
})

interface Setup {
  laptop: Device
  phone: Device
  cafe: string
  panel: string
  category: string
}

async function twoDevices(): Promise<Setup> {
  const laptop = await signedInDevice()
  const [{ id: routeId }] = await laptop.db.query<{ id: string }>(
    "SELECT id FROM routes WHERE type = 'personal'",
  )
  const panel = await createPanel(laptop.db, routeId, 'Trip', 'USD', 50)
  await logSyncEntry(laptop.db, USER.id, 'panels', panel.id, 'create', { ...panel })
  const category = await createCategory(laptop.db, routeId, 'Coffee', '#fff', 50)
  await logSyncEntry(laptop.db, USER.id, 'categories', category.id, 'create', { ...category })
  const { id: cafe } = await saveNewExpense(laptop.db, USER.id, {
    panelId: panel.id,
    categoryId: category.id,
    amount: 500,
    currency: 'USD',
    date: '2026-12-05',
    description: 'Corner Cafe',
  })
  await sync(laptop)
  await nextMoment()
  return { laptop, phone: await signedInDevice(), cafe, panel: panel.id, category: category.id }
}

async function addReceipt(device: Device, expenseKey: string | null, id = RECEIPT): Promise<void> {
  await createReceipt(device.db, USER.id, {
    id,
    expenseKey,
    contentType: 'image/jpeg',
    byteSize: 100,
  })
  await nextMoment()
}

async function removeCafe({ laptop, cafe }: Setup): Promise<() => Promise<void>> {
  const expense = (await getEditableExpense(laptop.db, USER.id, cafe))!
  const { undo } = await removeExpense(laptop.db, USER.id, expense)
  await nextMoment()
  return undo
}

async function stopFrom(device: Device, date: string): Promise<() => Promise<void>> {
  const { undo } = await removeRecurringSeries(device.db, USER.id, await occurrence(device, date))
  await nextMoment()
  return undo
}

const removeGroup =
  (table: GroupTable) =>
  ({ laptop, category, panel }: Setup): Promise<void> =>
    deleteGroup(laptop.db, USER.id, table, table === 'panels' ? panel : category)

async function inReview({ db }: Device): Promise<string[]> {
  return (await getUnlinkedReceipts(db)).map((receipt) => receipt.id)
}

async function attachedTo({ db }: Device, key: string): Promise<string[]> {
  return (await getExpenseReceipts(db, key)).map((receipt) => receipt.id)
}

// Syncs until everything has arrived and returns both devices with a new one, after checking that
// nobody sends anything more.
async function settle(devices: Device[], today = TODAY): Promise<Device[]> {
  const turn = async (device: Device): Promise<void> => {
    await sync(device)
    await generateRecurringExpenses(device.db, today)
    await sync(device)
  }
  for (let round = 0; round < 2; round++) for (const device of devices) await turn(device)
  const sent = server.entries.length
  const all = [...devices, await signedInDevice()]
  for (const device of all) await turn(device)
  expect(server.entries).toHaveLength(sent)
  return all
}

const DELETES = [
  { how: 'deleted', remove: removeCafe },
  { how: 'deleted with its category', remove: removeGroup('categories') },
  { how: 'deleted with its panel', remove: removeGroup('panels') },
]

describe('a receipt on an expense that another device deleted', () => {
  describe.each([{ pages: 'one page' }, { pages: 'a page for each entry', pageSize: 1 }])(
    'when the entries arrive on $pages',
    ({ pageSize }) => {
      beforeEach(() => {
        vi.mocked(fetch).mockRestore()
        server = installFakeSyncServer({ pageSize })
      })

      it.each(
        DELETES.flatMap((deletion) => [
          { ...deletion, order: 'the delete', isDeleteFirst: true },
          { ...deletion, order: 'the receipt', isDeleteFirst: false },
        ]),
      )('goes to review when it was $how and $order is sent first', async (given) => {
        // #given
        const setup = await twoDevices()
        const { laptop, phone, cafe } = setup

        // #when
        await given.remove(setup)
        await addReceipt(phone, cafe)
        const all = await settle(given.isDeleteFirst ? [laptop, phone] : [phone, laptop])

        // #then
        for (const device of all) expect(await inReview(device)).toEqual([RECEIPT])
      })
    },
  )

  it('goes to review when it was attached from there', async () => {
    // #given
    const setup = await twoDevices()
    await addReceipt(setup.phone, null)
    await settle([setup.phone, setup.laptop])

    // #when
    await removeCafe(setup)
    await changeReceipt(setup.phone.db, USER.id, RECEIPT, { expense_key: setup.cafe })
    const all = await settle([setup.laptop, setup.phone])

    // #then
    for (const device of all) expect(await inReview(device)).toEqual([RECEIPT])
  })

  it('is attached again after an undo of the delete', async () => {
    // #given
    const setup = await twoDevices()
    const undo = await removeCafe(setup)
    await addReceipt(setup.phone, setup.cafe)
    await settle([setup.laptop, setup.phone])

    // #when
    await undo()
    const all = await settle([setup.laptop, setup.phone])

    // #then
    for (const device of all) {
      expect(await inReview(device)).toEqual([])
      expect(await attachedTo(device, setup.cafe)).toEqual([RECEIPT])
    }
  })

  it('is attached again when a backup brings the expense back', async () => {
    // #given
    const setup = await twoDevices()
    const backup = await createBackup(setup.laptop.db)
    await removeGroup('categories')(setup)
    await addReceipt(setup.phone, setup.cafe)
    await settle([setup.laptop, setup.phone])

    // #when
    await restoreBackup(setup.laptop.db, USER.id, backup)
    const all = await settle([setup.laptop, setup.phone])

    // #then
    for (const device of all) {
      expect(await inReview(device)).toEqual([])
      expect(await attachedTo(device, setup.cafe)).toEqual([RECEIPT])
    }
  })

  it('stays with the expense it was given from review, also after an undo of the delete', async () => {
    // #given
    const setup = await twoDevices()
    const { laptop, phone, cafe, panel, category } = setup
    const undo = await removeCafe(setup)
    await addReceipt(phone, cafe)
    await settle([laptop, phone])
    const { id: bakery } = await saveNewExpense(phone.db, USER.id, {
      panelId: panel,
      categoryId: category,
      amount: 700,
      currency: 'USD',
      date: '2026-12-06',
      description: 'Bakery',
    })
    await changeReceipt(phone.db, USER.id, RECEIPT, { expense_key: bakery })

    // #when
    await undo()
    const all = await settle([laptop, phone])

    // #then
    for (const device of all) {
      expect(await inReview(device)).toEqual([])
      expect(await attachedTo(device, bakery)).toEqual([RECEIPT])
    }
  })

  it.each(['categories', 'panels'] as const)(
    'stays in review when the %s of the expense are deleted later',
    async (table) => {
      // #given
      const setup = await twoDevices()
      await removeCafe(setup)
      await addReceipt(setup.phone, setup.cafe)
      await settle([setup.laptop, setup.phone])

      // #when
      await removeGroup(table)(setup)
      const all = await settle([setup.laptop, setup.phone])

      // #then
      for (const device of all) expect(await inReview(device)).toEqual([RECEIPT])
    },
  )
})

describe('a receipt that was on an expense before its delete', () => {
  it.each(DELETES)('goes with it when it was $how', async ({ remove }) => {
    // #given
    const setup = await twoDevices()
    await addReceipt(setup.laptop, setup.cafe, OWN_RECEIPT)
    await settle([setup.laptop, setup.phone])

    // #when
    await remove(setup)
    await addReceipt(setup.phone, setup.cafe)
    const all = await settle([setup.laptop, setup.phone])

    // #then
    for (const device of all) {
      expect(await inReview(device)).toEqual([RECEIPT])
      expect((await getReceipt(device.db, OWN_RECEIPT))!.deleted_at).not.toBeNull()
    }
  })

  it('comes back with it after an undo, next to the one from the other device', async () => {
    // #given
    const setup = await twoDevices()
    await addReceipt(setup.laptop, setup.cafe, OWN_RECEIPT)
    await settle([setup.laptop, setup.phone])
    const undo = await removeCafe(setup)
    await addReceipt(setup.phone, setup.cafe)
    await settle([setup.laptop, setup.phone])

    // #when
    await undo()
    const all = await settle([setup.laptop, setup.phone])

    // #then
    for (const device of all) {
      expect(await attachedTo(device, setup.cafe)).toEqual([OWN_RECEIPT, RECEIPT])
    }
  })
})

describe('a receipt on a charge of a series', () => {
  it('goes to review when another device deleted that charge', async () => {
    // #given
    const { laptop } = await deviceWithSeries()
    const phone = await signedInDevice()
    const charge = await occurrence(phone, '2026-11-05')

    // #when
    await removeExpense(laptop.db, USER.id, await occurrence(laptop, '2026-11-05'))
    await addReceipt(phone, expenseOccurrenceKey(charge))
    const all = await settle([laptop, phone])

    // #then
    for (const device of all) expect(await inReview(device)).toEqual([RECEIPT])
  })

  it('goes to review when another device deleted the category of the series', async () => {
    // #given
    const { laptop, bills } = await deviceWithSeries()
    const phone = await signedInDevice()
    const charge = await occurrence(phone, '2026-11-05')

    // #when
    await deleteGroup(laptop.db, USER.id, 'categories', bills)
    await addReceipt(phone, expenseOccurrenceKey(charge))
    const all = await settle([laptop, phone])

    // #then
    for (const device of all) expect(await inReview(device)).toEqual([RECEIPT])
  })

  it.each([
    { charge: 'both devices have', date: '2026-12-05' },
    { charge: 'only the other device has', date: '2027-01-05' },
  ])('is attached again when a stop before a charge $charge is undone', async ({ date }) => {
    // #given
    const { laptop } = await deviceWithSeries()
    const phone = await signedInDevice()
    await generateRecurringExpenses(phone.db, JANUARY)
    const key = expenseOccurrenceKey(await occurrence(phone, date))
    await addReceipt(phone, key)
    const undo = await stopFrom(laptop, '2026-12-05')
    const whileStopped = await settle([laptop, phone], JANUARY)
    for (const device of whileStopped) expect(await inReview(device)).toEqual([RECEIPT])

    // #when
    await undo()
    const all = await settle([laptop, phone], JANUARY)

    // #then
    for (const device of all) {
      expect(await inReview(device)).toEqual([])
      expect(await attachedTo(device, key)).toEqual([RECEIPT])
    }
  })

  it('stays on a charge that this device has not added yet', async () => {
    // #given
    const { laptop } = await deviceWithSeries()
    const [first] = await laptop.db.query<ExpenseRow>(
      'SELECT * FROM expenses WHERE source_expense_id IS NULL',
    )
    const key = `${first.id}:2027-01-05`
    await addReceipt(laptop, null)

    // #when
    await changeReceipt(laptop.db, USER.id, RECEIPT, { expense_key: key })

    // #then
    expect(await inReview(laptop)).toEqual([])
    expect(await attachedTo(laptop, key)).toEqual([RECEIPT])
  })

  it('goes to review when another device deleted the category of only that charge', async () => {
    // #given
    const { laptop, food } = await deviceWithSeries()
    await changeOccurrence(laptop, '2026-11-05', { categoryId: food })
    await sync(laptop)
    const phone = await signedInDevice()
    const key = expenseOccurrenceKey(await occurrence(phone, '2026-11-05'))

    // #when
    await deleteGroup(laptop.db, USER.id, 'categories', food)
    await addReceipt(phone, key)
    const all = await settle([laptop, phone])

    // #then
    for (const device of all) expect(await inReview(device)).toEqual([RECEIPT])
  })
})

describe('a receipt that version 1.14.0 lost', () => {
  it('goes to review on the updated device and on a new one', async () => {
    // #given
    const setup = await twoDevices()
    const { laptop, phone, cafe } = setup
    await addReceipt(phone, cafe)
    await sync(phone)
    await sync(laptop)
    const deletedAt = new Date().toISOString()
    await laptop.db.execute('UPDATE expenses SET deleted_at = ? WHERE id = ?', [deletedAt, cafe])
    await logSyncEntry(laptop.db, USER.id, 'expenses', cafe, 'delete', {
      id: cafe,
      deleted_at: deletedAt,
    })

    // #when
    const all = await settle([laptop, phone])

    // #then
    for (const device of all) expect(await inReview(device)).toEqual([RECEIPT])
  })
})
