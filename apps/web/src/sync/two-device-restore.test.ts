import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createBackup, restoreBackup, type PancakeBackup } from '../db/backup.js'
import { removeExpense } from '@pancakemaker/ledger/expense-actions'
import { deleteGroup } from '@pancakemaker/ledger/group-deletes'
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
  USER,
  type Device,
} from './test-devices.js'

const EVERY_CHARGE = ['2026-10-05 5000', '2026-11-05 7300', '2026-12-05 5000']

beforeEach(() => {
  setUpFakeServer()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('restoring a charge deleted with its category', () => {
  async function deviceWithoutFood(): Promise<{ laptop: Device; backup: PancakeBackup }> {
    const { laptop, food } = await deviceWithSeries()
    await changeOccurrence(laptop, '2026-11-05', { categoryId: food, amount: 7300 })
    const backup = await createBackup(laptop.db)
    await sync(laptop)
    await nextMoment()
    await deleteGroup(laptop.db, USER.id, 'categories', food)
    await sync(laptop)
    await nextMoment()
    return { laptop, backup }
  }

  it('brings it back on every device', async () => {
    // #given
    const { laptop, backup } = await deviceWithoutFood()
    const phone = await signedInDevice()

    // #when
    const summary = await restoreBackup(laptop.db, USER.id, backup)
    for (const device of [laptop, phone]) await sync(device)

    // #then
    expect(summary.added).toBe(1)
    expect(await liveCharges(laptop)).toEqual(EVERY_CHARGE)
    expect(await liveCharges(phone)).toEqual(EVERY_CHARGE)
  })

  it('brings it back when restored on a new device before signing in', async () => {
    // #given
    const { laptop, backup } = await deviceWithoutFood()
    const phone = await localDevice()
    const [{ id }] = await phone.db.query<{ id: string }>('SELECT id FROM users')
    await restoreBackup(phone.db, id, backup)

    // #when
    await signIn(phone)
    await sync(laptop)

    // #then
    expect(await liveCharges(phone)).toEqual(EVERY_CHARGE)
    expect(await liveCharges(laptop)).toEqual(EVERY_CHARGE)
  })

  it('leaves out one that was then deleted by itself', async () => {
    // #given
    const { laptop, backup } = await deviceWithoutFood()
    await restoreBackup(laptop.db, USER.id, backup)
    await nextMoment()
    await removeExpense(laptop.db, USER.id, await occurrence(laptop, '2026-11-05'))

    // #when
    await restoreBackup(laptop.db, USER.id, backup)

    // #then
    expect(await liveCharges(laptop)).toEqual(['2026-10-05 5000', '2026-12-05 5000'])
  })
})
