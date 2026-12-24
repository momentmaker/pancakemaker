import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  changeRecurrenceDay,
  editExpense,
  removeExpense,
  removeRecurringSeries,
} from '@pancakemaker/ledger/expense-actions'
import { deleteGroup } from '@pancakemaker/ledger/group-deletes'
import type { UndoEntry } from '@pancakemaker/ledger/undo-entry'
import { generateRecurringExpenses } from '@pancakemaker/ledger/recurring-generator'
import type { FakeSyncServer } from './test-sync-server.js'
import {
  changeOccurrence,
  deviceWithSeries,
  firstCharge,
  nextMoment,
  occurrence,
  setUpFakeServer,
  settle,
  signedInDevice,
  syncAndGenerate,
  TODAY,
  USER,
  type Device,
} from './test-devices.js'

let server: FakeSyncServer

beforeEach(() => {
  server = setUpFakeServer()
})

afterEach(() => {
  vi.restoreAllMocks()
})

const PAST = ['2026-10-05 5000', '2026-11-05 5000', '2026-12-05 5000']

const moveToDay = async (device: Device, day: number): Promise<UndoEntry> =>
  changeRecurrenceDay(device.db, USER.id, await occurrence(device, '2026-12-05'), day)

type TwoDevices = Awaited<ReturnType<typeof deviceWithSeries>> & { phone: Device }

async function twoDevices(): Promise<TwoDevices> {
  return { ...(await deviceWithSeries()), phone: await signedInDevice() }
}

const inOrder = (when: string, laptop: Device, phone: Device): Device[] =>
  when === 'first' ? [phone, laptop] : [laptop, phone]

describe('a series that moved to another day on one device', () => {
  it('moves on the other one too', async () => {
    const { laptop, phone } = await twoDevices()
    await moveToDay(laptop, 20)
    expect(await settle(server, [laptop, phone], '2027-02-22')).toEqual([
      ...PAST,
      '2027-01-20 5000',
      '2027-02-20 5000',
    ])
  })

  it.each(['first', 'last'])(
    'has one charge a month after the other device added one on the old day, synced %s',
    async (when) => {
      // #given
      const { laptop, phone } = await twoDevices()
      await moveToDay(laptop, 20)

      // #when
      await generateRecurringExpenses(phone.db, '2027-01-06')
      await nextMoment()
      await generateRecurringExpenses(laptop.db, '2027-01-21')

      // #then
      const january = [...PAST, '2027-01-20 5000']
      const devices = inOrder(when, laptop, phone)
      expect(await settle(server, devices, '2027-01-22')).toEqual(january)
      expect(await settle(server, devices, '2027-02-22')).toEqual([...january, '2027-02-20 5000'])
    },
  )

  it.each(['first', 'last'])(
    'keeps the charge that was changed on the other device, synced %s',
    async (when) => {
      // #given
      const { laptop, phone } = await twoDevices()
      await moveToDay(laptop, 20)
      await generateRecurringExpenses(laptop.db, '2027-01-21')

      // #when
      await generateRecurringExpenses(phone.db, '2027-01-06')
      await nextMoment()
      await changeOccurrence(phone, '2027-01-05', { amount: 5500 })

      // #then
      expect(await settle(server, inOrder(when, laptop, phone), '2027-01-22')).toEqual([
        ...PAST,
        '2027-01-05 5500',
      ])
    },
  )

  it.each(['first', 'last'])(
    'has no charge for a month that was removed on the other device, synced %s',
    async (when) => {
      // #given
      const { laptop, phone } = await twoDevices()
      await moveToDay(laptop, 20)
      await generateRecurringExpenses(laptop.db, '2027-01-21')

      // #when
      await generateRecurringExpenses(phone.db, '2027-01-06')
      await removeExpense(phone.db, USER.id, await occurrence(phone, '2027-01-05'))

      // #then
      expect(await settle(server, inOrder(when, laptop, phone), '2027-01-22')).toEqual(PAST)
    },
  )

  it.each(['first', 'last'])(
    'keeps its day when the other device changes the first charge, synced %s',
    async (when) => {
      // #given
      const { laptop, phone } = await twoDevices()
      await moveToDay(laptop, 20)
      await nextMoment()

      // #when
      const first = await firstCharge(phone)
      await editExpense(phone.db, USER.id, first, {
        panelId: first.panel_id,
        categoryId: first.category_id,
        amount: 4000,
        date: first.date,
        description: 'power',
      })

      // #then
      await settle(server, inOrder(when, laptop, phone), TODAY)
      expect(await settle(server, [laptop, phone], '2027-01-22')).toEqual([
        '2026-10-05 4000',
        '2026-11-05 5000',
        '2026-12-05 5000',
        '2027-01-20 5000',
      ])
    },
  )

  it.each(['first', 'last'])('stops when the other device stopped it, synced %s', async (when) => {
    // #given
    const { laptop, phone } = await twoDevices()

    // #when
    await moveToDay(laptop, 20)
    await removeRecurringSeries(phone.db, USER.id, await occurrence(phone, '2026-12-05'))

    // #then
    expect(await settle(server, inOrder(when, laptop, phone), '2027-01-22')).toEqual(
      PAST.slice(0, 2),
    )
  })

  it('shows the charge on the old day again when the move is undone', async () => {
    // #given
    const { laptop, phone } = await twoDevices()
    const move = await moveToDay(laptop, 20)
    await generateRecurringExpenses(phone.db, '2027-01-06')
    await nextMoment()
    await syncAndGenerate(laptop, '2027-01-21')
    await syncAndGenerate(phone, '2027-01-21')

    // #when
    await move.undo()

    // #then
    expect(await settle(server, [laptop, phone], '2027-02-22')).toEqual([
      ...PAST,
      '2027-01-05 5000',
      '2027-02-05 5000',
    ])
  })

  it('keeps the charge it got on the new day when the move is undone', async () => {
    // #given
    const { laptop, phone } = await twoDevices()
    const move = await moveToDay(laptop, 2)
    const january = [...PAST, '2027-01-02 5000']
    expect(await settle(server, [laptop, phone], '2027-01-03')).toEqual(january)

    // #when
    await move.undo()

    // #then
    expect(await settle(server, [laptop, phone], '2027-02-22')).toEqual([
      ...january,
      '2027-02-05 5000',
    ])
  })

  it.each(['laptop', 'phone'])(
    'keeps its charge when the %s deletes the category of a hidden one',
    async (name) => {
      // #given
      const { laptop, phone, bills, food } = await twoDevices()
      const first = await firstCharge(laptop)
      await editExpense(laptop.db, USER.id, first, {
        panelId: first.panel_id,
        categoryId: food,
        amount: first.amount,
        date: first.date,
        description: 'power',
      })
      for (const date of ['2026-11-05', '2026-12-05']) {
        await changeOccurrence(laptop, date, { categoryId: food })
      }
      await moveToDay(laptop, 20)
      await generateRecurringExpenses(phone.db, '2027-01-06')
      await nextMoment()
      const january = [...PAST, '2027-01-20 5000']
      expect(await settle(server, [laptop, phone], '2027-01-21')).toEqual(january)

      // #when
      const device = name === 'laptop' ? laptop : phone
      await deleteGroup(device.db, USER.id, 'categories', bills)

      // #then
      expect(await settle(server, [laptop, phone], '2027-01-21')).toEqual(january)
    },
  )
})
