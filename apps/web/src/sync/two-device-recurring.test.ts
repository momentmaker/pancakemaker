import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import {
  editExpense,
  getEditableExpense,
  removeExpense,
  removeRecurringSeries,
  type EditableExpense,
} from '@pancakemaker/ledger/expense-actions'
import { expenseOccurrenceKey } from '@pancakemaker/ledger/expense-key'
import { deleteGroup } from '@pancakemaker/ledger/group-deletes'
import { tagExpense } from '@pancakemaker/ledger/lenses'
import { createCategory, logSyncEntry, type ExpenseRow } from '@pancakemaker/ledger/queries'
import {
  createReceipt,
  getExpenseReceipts,
  getReceipt,
  getUnlinkedReceipts,
} from '@pancakemaker/ledger/receipts'
import { generateRecurringExpenses } from '@pancakemaker/ledger/recurring-generator'
import { saveNewExpense } from '@pancakemaker/ledger/save-expense'
import { createBackup, restoreBackup } from '../db/backup.js'
import type { FakeSyncServer } from './test-sync-server.js'
import {
  changeOccurrence,
  deviceWithSeries,
  liveCharges,
  localDevice,
  nextMoment,
  occurrence,
  setUpFakeServer,
  signedInDevice,
  signIn,
  sync,
  TODAY,
  USER,
  type Device,
} from './test-devices.js'

async function charges(device: Device): Promise<string[]> {
  await generateRecurringExpenses(device.db, TODAY)
  return liveCharges(device)
}

async function firstCharge(device: Device): Promise<EditableExpense> {
  const [row] = await device.db.query<ExpenseRow>(
    'SELECT * FROM expenses WHERE source_expense_id IS NULL',
  )
  return (await getEditableExpense(device.db, USER.id, row.id))!
}

async function changeFirstCharge(
  device: Device,
  change: { amount?: number; categoryId?: string },
): Promise<void> {
  const first = await firstCharge(device)
  await editExpense(device.db, USER.id, first, {
    panelId: first.panel_id,
    categoryId: change.categoryId ?? first.category_id,
    amount: change.amount ?? first.amount,
    date: first.date,
    description: first.description ?? '',
  })
}

// Like the app, which adds the charges that are due after each sync.
async function syncAndGenerate(device: Device, today: string): Promise<void> {
  await sync(device)
  await generateRecurringExpenses(device.db, today)
  await sync(device)
  await nextMoment()
}

// Syncs until everything has arrived, then checks that both devices and a new one agree, also on
// what they show where, and that they don't keep answering each other.
async function settle(devices: Device[], today: string): Promise<string[]> {
  for (let round = 0; round < 3; round++) {
    for (const device of devices) await syncAndGenerate(device, today)
  }
  const sent = server.entries.length
  for (const device of devices) await syncAndGenerate(device, today)
  const tablet = await signedInDevice()
  await syncAndGenerate(tablet, today)
  expect(server.entries).toHaveLength(sent)
  const places = (device: Device): Promise<unknown[]> =>
    device.db.query(
      `SELECT id, date, amount, category_id, panel_id FROM expenses
       WHERE deleted_at IS NULL ORDER BY id`,
    )
  const [first, ...others] = [...devices, tablet]
  for (const device of others) expect(await places(device)).toEqual(await places(first))
  return liveCharges(first)
}

let server: FakeSyncServer

beforeEach(() => {
  server = setUpFakeServer()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('occurrences of a recurring series on a new device', () => {
  it('shows the amount one occurrence was changed to', async () => {
    // #given
    const { laptop } = await deviceWithSeries()
    const november = await occurrence(laptop, '2026-11-05')
    await editExpense(laptop.db, USER.id, november, {
      panelId: november.panel_id,
      categoryId: november.category_id,
      amount: 7300,
      date: november.date,
      description: 'power',
    })
    await sync(laptop)

    // #when
    const phone = await signedInDevice()

    // #then
    expect(await charges(phone)).toEqual(['2026-10-05 5000', '2026-11-05 7300', '2026-12-05 5000'])
    expect(await charges(phone)).toEqual(await charges(laptop))
  })

  it('leaves out an occurrence that was deleted', async () => {
    // #given
    const { laptop } = await deviceWithSeries()
    await removeExpense(laptop.db, USER.id, await occurrence(laptop, '2026-11-05'))
    await sync(laptop)

    // #when
    const phone = await signedInDevice()

    // #then
    expect(await charges(phone)).toEqual(['2026-10-05 5000', '2026-12-05 5000'])
  })

  it('shows an occurrence whose delete was undone', async () => {
    // #given
    const { laptop } = await deviceWithSeries()
    const { undo } = await removeExpense(laptop.db, USER.id, await occurrence(laptop, '2026-11-05'))
    await undo()
    await sync(laptop)

    // #when
    const phone = await signedInDevice()

    // #then
    expect(await charges(phone)).toEqual(['2026-10-05 5000', '2026-11-05 5000', '2026-12-05 5000'])
  })

  it('shows a tag added to one occurrence', async () => {
    // #given
    const { laptop } = await deviceWithSeries()
    const november = await occurrence(laptop, '2026-11-05')
    await tagExpense(laptop.db, USER.id, november.id, ['winter'])
    await sync(laptop)

    // #when
    const phone = await signedInDevice()

    // #then
    expect(await phone.db.query('SELECT expense_id FROM expense_tags')).toEqual([
      { expense_id: november.id },
    ])
  })
})

describe('occurrences generated on two devices', () => {
  it('keeps an edit when another device generates the same occurrence later', async () => {
    // #given
    const { laptop } = await deviceWithSeries()
    const phone = await signedInDevice()
    await phone.db.execute('DELETE FROM expenses WHERE source_expense_id IS NOT NULL')
    const november = await occurrence(laptop, '2026-11-05')
    await editExpense(laptop.db, USER.id, november, {
      panelId: november.panel_id,
      categoryId: november.category_id,
      amount: 7300,
      date: november.date,
      description: 'power',
    })
    await sync(laptop)
    await nextMoment()

    // #when
    await generateRecurringExpenses(phone.db, TODAY)
    await sync(phone)
    await sync(laptop)

    // #then
    const expected = ['2026-10-05 5000', '2026-11-05 7300', '2026-12-05 5000']
    expect(await charges(laptop)).toEqual(expected)
    expect(await charges(phone)).toEqual(expected)
  })

  it.each(['laptop', 'phone'])(
    'agrees on the price when the %s generated a new month first',
    async (first) => {
      // #given
      const { laptop } = await deviceWithSeries()
      const phone = await signedInDevice()
      const december = await occurrence(laptop, '2026-12-05')
      await editExpense(laptop.db, USER.id, december, {
        panelId: december.panel_id,
        categoryId: december.category_id,
        amount: 7300,
        date: december.date,
        description: 'power',
      })
      await sync(laptop)

      // #when
      const order = first === 'laptop' ? [laptop, phone] : [phone, laptop]
      for (const device of order) {
        await generateRecurringExpenses(device.db, '2027-01-22')
        await nextMoment()
      }
      for (const device of [laptop, phone, laptop]) await sync(device)
      const tablet = await signedInDevice()

      // #then
      const january = first === 'laptop' ? 7300 : 5000
      const expected = [
        '2026-10-05 5000',
        '2026-11-05 5000',
        '2026-12-05 7300',
        `2027-01-05 ${january}`,
      ]
      expect(await charges(laptop)).toEqual(expected)
      expect(await charges(phone)).toEqual(expected)
      expect(await charges(tablet)).toEqual(expected)
    },
  )

  it('repairs an occurrence that missed an edit on an older version', async () => {
    // #given
    const { laptop } = await deviceWithSeries()
    const phone = await signedInDevice()
    const november = await occurrence(laptop, '2026-11-05')
    const later = new Date(Date.parse(november.created_at) + 1000).toISOString()
    await laptop.db.execute('UPDATE expenses SET amount = 7300, updated_at = ? WHERE id = ?', [
      later,
      november.id,
    ])
    const [edited] = await laptop.db.query<ExpenseRow>('SELECT * FROM expenses WHERE id = ?', [
      november.id,
    ])
    await logSyncEntry(laptop.db, USER.id, 'expenses', november.id, 'create', {
      ...edited,
      generated: true,
    })

    // #when
    await sync(laptop)
    await sync(phone)

    // #then
    expect(await charges(phone)).toEqual(['2026-10-05 5000', '2026-11-05 7300', '2026-12-05 5000'])
  })

  it('does not bring back a series deleted with its category', async () => {
    // #given
    const { laptop, bills } = await deviceWithSeries()
    const phone = await signedInDevice()
    await deleteGroup(laptop.db, USER.id, 'categories', bills)
    await sync(laptop)
    await nextMoment()

    // #when
    await generateRecurringExpenses(phone.db, '2027-01-22')
    await sync(phone)
    await sync(laptop)

    // #then
    expect(await charges(laptop)).toEqual([])
    expect(await charges(phone)).toEqual([])
    expect(await laptop.db.query('SELECT id FROM categories WHERE id = ?', [bills])).toEqual([])
  })

  it('agrees where a series is when its category was deleted elsewhere first', async () => {
    // #given
    const laptop = await signedInDevice()
    const phone = await signedInDevice()
    const [place] = await laptop.db.query<{ panel: string; from: string; to: string }>(
      `SELECT p.id AS panel, MIN(c.id) AS "from", MAX(c.id) AS "to"
       FROM panels p JOIN categories c ON c.route_id = p.route_id
       WHERE p.recurrence_type = 'monthly' GROUP BY p.id LIMIT 1`,
    )
    await deleteGroup(laptop.db, USER.id, 'categories', place.from, place.to)
    await sync(laptop)
    await nextMoment()

    // #when
    await saveNewExpense(phone.db, USER.id, {
      panelId: place.panel,
      categoryId: place.from,
      amount: 5000,
      currency: 'USD',
      date: '2026-10-05',
    })
    await generateRecurringExpenses(phone.db, TODAY)
    await sync(phone)
    await sync(laptop)

    // #then
    const places = (device: Device): Promise<unknown[]> =>
      device.db.query('SELECT date, category_id FROM expenses ORDER BY date')
    expect(await places(phone)).toEqual(await places(laptop))
  })

  it('does not add a second charge for a date that has one under an older ID', async () => {
    // #given
    const { laptop } = await deviceWithSeries()
    const phone = await signedInDevice()
    await phone.db.execute(
      "UPDATE expenses SET id = 'older-id' WHERE date = '2026-11-05' AND source_expense_id IS NOT NULL",
    )

    // #when
    await sync(laptop)
    await sync(phone)

    // #then
    expect(await charges(phone)).toEqual(['2026-10-05 5000', '2026-11-05 5000', '2026-12-05 5000'])
  })
})

describe('an occurrence deleted together with its category', () => {
  it('stays deleted while its series continues in another category', async () => {
    // #given
    const { laptop, food } = await deviceWithSeries()
    const phone = await signedInDevice()
    await charges(phone)
    const december = await occurrence(laptop, '2026-12-05')
    await editExpense(laptop.db, USER.id, december, {
      panelId: december.panel_id,
      categoryId: food,
      amount: december.amount,
      date: december.date,
      description: 'power',
    })

    // #when
    await deleteGroup(laptop.db, USER.id, 'categories', food)
    await sync(laptop)
    await nextMoment()
    await sync(phone)
    const tablet = await signedInDevice()

    // #then
    const expected = ['2026-10-05 5000', '2026-11-05 5000']
    expect(await charges(laptop)).toEqual(expected)
    expect(await charges(phone)).toEqual(expected)
    expect(await charges(tablet)).toEqual(expected)
  })

  it('stays deleted with its series when another device moved the first charge', async () => {
    // #given
    const { laptop, bills, food } = await deviceWithSeries()
    const phone = await signedInDevice()
    await deleteGroup(laptop.db, USER.id, 'categories', bills)
    const [root] = await phone.db.query<ExpenseRow>(
      'SELECT * FROM expenses WHERE source_expense_id IS NULL',
    )
    await editExpense(phone.db, USER.id, (await getEditableExpense(phone.db, USER.id, root.id))!, {
      panelId: root.panel_id,
      categoryId: food,
      amount: root.amount,
      date: root.date,
      description: 'power',
    })

    // #when
    await sync(laptop)
    await nextMoment()
    await sync(phone)
    await sync(laptop)

    // #then
    expect(await charges(laptop)).toEqual([])
    expect(await charges(phone)).toEqual([])
  })
})

it('does not bring back a charge generated before its series was deleted elsewhere', async () => {
  // #given
  const { laptop, bills, food } = await deviceWithSeries()
  await changeOccurrence(laptop, '2026-11-05', { categoryId: food })
  await sync(laptop)
  const phone = await signedInDevice()
  await generateRecurringExpenses(phone.db, '2027-01-22')

  // #when
  await deleteGroup(laptop.db, USER.id, 'categories', bills)
  await sync(laptop)
  await nextMoment()
  for (const device of [phone, laptop]) await sync(device)

  // #then
  expect(await liveCharges(phone)).toEqual(['2026-11-05 5000'])
  expect(await liveCharges(laptop)).toEqual(['2026-11-05 5000'])
})

describe('a series stopped on one device while another one changes it', () => {
  const stop = async (device: Device, date: string): Promise<() => Promise<void>> =>
    (await removeRecurringSeries(device.db, USER.id, await occurrence(device, date))).undo

  it.each(['first', 'last'])(
    'stays stopped when its first charge is edited, synced %s',
    async (when) => {
      // #given
      const { laptop } = await deviceWithSeries()
      const phone = await signedInDevice()

      // #when
      await stop(laptop, '2026-11-05')
      await changeFirstCharge(phone, { amount: 6000 })
      const devices = when === 'first' ? [phone, laptop] : [laptop, phone]

      // #then
      expect(await settle(devices, '2027-01-22')).toEqual(['2026-10-05 6000'])
    },
  )

  it.each(['first', 'last'])('stays stopped when a charge is edited, synced %s', async (when) => {
    // #given
    const { laptop } = await deviceWithSeries()
    const phone = await signedInDevice()

    // #when
    await stop(laptop, '2026-12-05')
    await changeOccurrence(phone, '2026-11-05', { amount: 6000 })
    await changeOccurrence(phone, '2026-12-05', { amount: 7000 })
    const devices = when === 'first' ? [phone, laptop] : [laptop, phone]

    // #then
    expect(await settle(devices, '2027-01-22')).toEqual(['2026-10-05 5000', '2026-11-05 6000'])
  })

  it('stays stopped when the first charge was deleted and restored elsewhere', async () => {
    // #given
    const { laptop } = await deviceWithSeries()
    const phone = await signedInDevice()
    const { undo } = await removeExpense(phone.db, USER.id, await firstCharge(phone))

    // #when
    await stop(laptop, '2026-11-05')
    await sync(laptop)
    await undo()

    // #then
    expect(await settle([phone, laptop], TODAY)).toEqual(['2026-10-05 5000'])
  })

  it('stays deleted when its first charge was deleted elsewhere', async () => {
    // #given
    const { laptop } = await deviceWithSeries()
    const phone = await signedInDevice()

    // #when
    await removeExpense(phone.db, USER.id, await firstCharge(phone))
    await stop(laptop, '2026-12-05')

    // #then
    expect(await settle([phone, laptop], TODAY)).toEqual(['2026-11-05 5000'])
  })

  it.each([
    { knows: 'after the charge arrived', phoneFirst: true },
    { knows: 'before the charge arrived', phoneFirst: false },
  ])('shows a charge generated elsewhere again when undone $knows', async ({ phoneFirst }) => {
    // #given
    const { laptop } = await deviceWithSeries()
    const phone = await signedInDevice()
    await generateRecurringExpenses(phone.db, '2027-01-22')
    await changeOccurrence(phone, '2027-01-05', { amount: 7300 })
    const undo = await stop(laptop, '2026-12-05')

    // #when
    const order = phoneFirst ? [phone, laptop, phone] : [laptop, phone]
    for (const device of order) await syncAndGenerate(device, '2027-01-22')
    await undo()

    // #then
    expect(await settle([laptop, phone], '2027-01-22')).toEqual([
      '2026-10-05 5000',
      '2026-11-05 5000',
      '2026-12-05 5000',
      '2027-01-05 7300',
    ])
  })

  it('keeps a charge deleted elsewhere deleted when the stop is undone', async () => {
    // #given
    const { laptop } = await deviceWithSeries()
    const phone = await signedInDevice()
    await generateRecurringExpenses(phone.db, '2027-01-22')
    const undo = await stop(laptop, '2026-12-05')
    for (const device of [laptop, phone, laptop]) await syncAndGenerate(device, '2027-01-22')

    // #when
    const [january] = await phone.db.query<ExpenseRow>(
      "SELECT * FROM expenses WHERE date = '2027-01-05'",
    )
    await logSyncEntry(phone.db, USER.id, 'expenses', january.id, 'delete', { id: january.id })
    for (const device of [phone, laptop]) await sync(device)
    await undo()

    // #then
    expect(await settle([laptop, phone], '2027-01-22')).toEqual([
      '2026-10-05 5000',
      '2026-11-05 5000',
      '2026-12-05 5000',
    ])
  })

  it.each([
    { charge: 'both devices have', date: '2026-12-05' },
    { charge: 'only the other device has', date: '2027-01-05' },
  ])(
    'puts a receipt added elsewhere to a charge $charge in Receipts to review',
    async ({ date }) => {
      // #given
      const { laptop } = await deviceWithSeries()
      const phone = await signedInDevice()
      await generateRecurringExpenses(phone.db, '2027-01-22')
      const key = expenseOccurrenceKey(await occurrence(phone, date))
      const id = '11111111-1111-4111-8111-111111111111'
      await createReceipt(phone.db, USER.id, {
        id,
        expenseKey: key,
        contentType: 'image/jpeg',
        byteSize: 100,
      })

      // #when
      await stop(laptop, '2026-12-05')
      await settle([laptop, phone], '2027-01-22')

      // #then
      for (const device of [laptop, phone, await signedInDevice()]) {
        expect((await getUnlinkedReceipts(device.db)).map((receipt) => receipt.id)).toEqual([id])
      }
    },
  )

  it('brings the receipts of its charges back with an undo', async () => {
    // #given
    const { laptop } = await deviceWithSeries()
    const phone = await signedInDevice()
    const key = expenseOccurrenceKey(await occurrence(laptop, '2026-12-05'))
    await createReceipt(laptop.db, USER.id, {
      id: '11111111-1111-4111-8111-111111111111',
      expenseKey: key,
      contentType: 'image/jpeg',
      byteSize: 100,
    })

    // #when
    const undo = await stop(laptop, '2026-12-05')
    for (const device of [laptop, phone]) await syncAndGenerate(device, TODAY)
    await undo()
    await settle([laptop, phone], TODAY)

    // #then
    expect(await getExpenseReceipts(phone.db, key)).toHaveLength(1)
  })
})

describe('a charge past the end of a stopped series', () => {
  // The laptop stopped the series without knowing of the charge that the phone had added.
  async function stoppedSeries(): Promise<{
    laptop: Device
    phone: Device
    undo: () => Promise<void>
  }> {
    const { laptop } = await deviceWithSeries()
    const phone = await signedInDevice()
    await generateRecurringExpenses(phone.db, '2027-01-22')
    await changeOccurrence(phone, '2027-01-05', { amount: 7300 })
    const december = await occurrence(laptop, '2026-12-05')
    const { undo } = await removeRecurringSeries(laptop.db, USER.id, december)
    for (const device of [laptop, phone, laptop]) await syncAndGenerate(device, '2027-01-22')
    return { laptop, phone, undo }
  }

  const STOPPED = ['2026-10-05 5000', '2026-11-05 5000']
  const RESTORED = [...STOPPED, '2026-12-05 5000', '2027-01-05 7300']

  async function restoredDevice(from: Device): Promise<Device> {
    const device = await localDevice()
    const [{ id }] = await device.db.query<{ id: string }>('SELECT id FROM users')
    await restoreBackup(device.db, id, await createBackup(from.db))
    return device
  }

  const isTimeOrNull = (value: unknown): boolean =>
    value === null || (typeof value === 'string' && !Number.isNaN(Date.parse(value)))

  it('never leaves the device with something else than a time as deleted_at', async () => {
    // #given
    const { laptop, phone } = await stoppedSeries()

    // #when
    const { expenses } = await createBackup(phone.db)
    const restored = await restoredDevice(phone)
    await signIn(restored)
    await settle([laptop, phone, restored], '2027-01-22')

    // #then
    const sent = server.entries
      .map((entry) => (JSON.parse(entry.payload) as { deleted_at?: unknown }).deleted_at)
      .filter((value) => value !== undefined)
    const backedUp = expenses.map((row) => row.deleted_at)
    expect([...sent, ...backedUp].filter((value) => !isTimeOrNull(value))).toEqual([])
  })

  it('is marked with the same valid time on every device', async () => {
    // #given
    const { laptop, phone } = await stoppedSeries()

    // #when
    const times = await Promise.all(
      [laptop, phone, await signedInDevice()].map(({ db }) =>
        db.query<{ deleted_at: string }>(
          "SELECT deleted_at FROM expenses WHERE date = '2027-01-05'",
        ),
      ),
    )

    // #then
    const deletedAt = times.flat().map((row) => row.deleted_at)
    expect(new Set(deletedAt).size).toBe(1)
    expect(new Date(deletedAt[0]).toISOString()).toBe(deletedAt[0])
  })

  it('is hidden as soon as a backup is restored', async () => {
    // #given
    const { phone } = await stoppedSeries()

    // #when
    const restored = await restoredDevice(phone)

    // #then
    expect(await liveCharges(restored)).toEqual(STOPPED)
  })

  it('comes back with its own amount after a restore and a first sign-in', async () => {
    // #given
    const { laptop, phone, undo } = await stoppedSeries()
    const restored = await restoredDevice(phone)
    await signIn(restored)
    expect(await liveCharges(restored)).toEqual(STOPPED)

    // #when
    await undo()

    // #then
    expect(await settle([laptop, restored, phone], '2027-01-22')).toEqual(RESTORED)
  })

  // Version 1.14.0 only removed charges past the end while the first one was in a recurring panel.
  async function moveOutOfRecurringPanel(device: Device): Promise<void> {
    const { panel_id, route_id } = await firstCharge(device)
    const [target] = await device.db.query<{ id: string }>(
      'SELECT id FROM panels WHERE route_id = ? AND recurrence_type IS NULL LIMIT 1',
      [route_id],
    )
    await deleteGroup(device.db, USER.id, 'panels', panel_id, target.id)
  }

  it('stays when an older version showed it in a panel that is not recurring', async () => {
    // #given
    const { laptop } = await deviceWithSeries()
    await moveOutOfRecurringPanel(laptop)
    const { id } = await firstCharge(laptop)
    await laptop.db.execute("UPDATE expenses SET recurrence_end_date = '2026-11-04' WHERE id = ?", [
      id,
    ])
    const november = await occurrence(laptop, '2026-11-05')
    const receipt = '11111111-1111-4111-8111-111111111111'
    await createReceipt(laptop.db, USER.id, {
      id: receipt,
      expenseKey: expenseOccurrenceKey(november),
      contentType: 'image/jpeg',
      byteSize: 100,
    })

    // #when
    await syncAndGenerate(laptop, TODAY)

    // #then
    expect(await liveCharges(laptop)).toHaveLength(3)
    expect((await getReceipt(laptop.db, receipt))?.expense_key).not.toBeNull()
    expect(await getUnlinkedReceipts(laptop.db)).toEqual([])
  })

  it.each(['laptop', 'phone'])(
    'stays hidden when the %s then moves the series out of its panel',
    async (mover) => {
      // #given
      const { laptop, phone } = await stoppedSeries()

      // #when
      await moveOutOfRecurringPanel(mover === 'laptop' ? laptop : phone)

      // #then
      expect(await settle([laptop, phone], '2027-01-22')).toEqual(STOPPED)
    },
  )

  it('stays hidden after a restore once its series is not in a recurring panel any more', async () => {
    // #given
    const { laptop, phone } = await stoppedSeries()
    await moveOutOfRecurringPanel(laptop)
    await settle([laptop, phone], '2027-01-22')

    // #when
    const restored = await restoredDevice(phone)
    const beforeSignIn = await liveCharges(restored)
    await signIn(restored)

    // #then
    expect(beforeSignIn).toEqual(STOPPED)
    expect(await settle([restored, laptop, phone], '2027-01-22')).toEqual(STOPPED)
  })
})
