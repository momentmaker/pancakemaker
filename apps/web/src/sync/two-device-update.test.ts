import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runMigrations } from '@pancakemaker/ledger/migrations'
import type { ExpenseRow } from '@pancakemaker/ledger/queries'
import { generateRecurringExpenses } from '@pancakemaker/ledger/recurring-generator'
import {
  changeOccurrence,
  deviceWithSeries,
  liveCharges,
  nextMoment,
  setUpFakeServer,
  signedInDevice,
  sync,
  TODAY,
  type Device,
} from './test-devices.js'
import type { FakeSyncServer } from './test-sync-server.js'

let server: FakeSyncServer

beforeEach(() => {
  server = setUpFakeServer()
})

afterEach(() => {
  vi.restoreAllMocks()
})

// Generated charges were neither sent nor logged by the version before.
async function returnToVersionBefore(devices: Device[]): Promise<void> {
  server.entries = server.entries.filter((entry) => !JSON.parse(entry.payload).generated)
  for (const device of devices) {
    await device.db.execute("DELETE FROM sync_log WHERE json_extract(payload, '$.generated')")
    await device.db.execute('DELETE FROM schema_migrations WHERE version = 8')
    delete device.storage.pancakemaker_occurrence_history
  }
}

// The version before can't apply a generated charge, but moves on past it.
async function syncOnVersionBefore(device: Device): Promise<void> {
  const rows = await device.db.query<ExpenseRow>('SELECT * FROM expenses')
  await sync(device)
  for (const row of rows) {
    await device.db.execute(
      'UPDATE expenses SET amount = ?, created_at = ?, updated_at = ?, deleted_at = ? WHERE id = ?',
      [row.amount, row.created_at, row.updated_at, row.deleted_at, row.id],
    )
  }
  delete device.storage.pancakemaker_occurrence_history
}

async function updateApp(device: Device): Promise<void> {
  await runMigrations(device.db)
  await sync(device)
  await nextMoment()
}

describe('updating devices that generated their own charges', () => {
  it('keeps the past amounts a device already shows', async () => {
    // #given
    const { laptop } = await deviceWithSeries()
    const phone = await signedInDevice()
    await changeOccurrence(laptop, '2026-12-05', { amount: 7300 })
    await sync(laptop)
    for (const today of ['2027-01-22', '2027-02-22']) {
      await generateRecurringExpenses(phone.db, today)
      await nextMoment()
      await generateRecurringExpenses(laptop.db, today)
    }
    await returnToVersionBefore([laptop, phone])
    await sync(phone)
    const before = await liveCharges(laptop)

    // #when
    for (const device of [laptop, phone, laptop, phone]) await updateApp(device)

    // #then
    expect(before.slice(-2)).toEqual(['2027-01-05 7300', '2027-02-05 7300'])
    expect(await liveCharges(laptop)).toEqual(before)
  })

  it('repairs a device that updates after it was sent the charges', async () => {
    // #given
    const { laptop } = await deviceWithSeries()
    const phone = await signedInDevice()
    await changeOccurrence(laptop, '2026-11-05', { amount: 7300 })
    server.entries = server.entries.filter(
      (entry) => entry.table_name !== 'expenses' || entry.action === 'create',
    )
    await laptop.db.execute("DELETE FROM sync_log WHERE action = 'update'")
    await returnToVersionBefore([laptop, phone])
    await updateApp(laptop)
    await syncOnVersionBefore(phone)

    // #when
    await updateApp(phone)

    // #then
    expect(await liveCharges(phone)).toEqual(await liveCharges(laptop))
    expect(await liveCharges(phone)).toContain('2026-11-05 7300')
  })

  it('repairs a charge that was generated and then changed while the device was behind', async () => {
    // #given
    const { laptop } = await deviceWithSeries()
    const phone = await signedInDevice()
    await returnToVersionBefore([phone])
    await generateRecurringExpenses(laptop.db, '2027-01-22')
    await nextMoment()
    await changeOccurrence(laptop, '2027-01-05', { amount: 8000 })
    await sync(laptop)
    await syncOnVersionBefore(phone)
    await phone.db.execute("DELETE FROM expenses WHERE date = '2027-01-05'")
    await nextMoment()
    await generateRecurringExpenses(phone.db, '2027-01-22')
    await phone.db.execute("DELETE FROM sync_log WHERE json_extract(payload, '$.generated')")

    // #when
    await updateApp(phone)

    // #then
    expect(await liveCharges(phone)).toContain('2027-01-05 8000')
  })

  it('shows the latest edit on a new device when an older one was sent after it', async () => {
    // #given
    const { laptop } = await deviceWithSeries()
    const phone = await signedInDevice()
    await changeOccurrence(laptop, '2026-11-05', { amount: 7300 })
    for (const device of [laptop, phone]) await sync(device)
    await nextMoment()
    await changeOccurrence(laptop, '2026-11-05', { amount: 8000 })
    await sync(laptop)
    await returnToVersionBefore([laptop, phone])
    await updateApp(phone)
    await updateApp(laptop)

    // #when
    const tablet = await signedInDevice()
    await generateRecurringExpenses(tablet.db, TODAY)

    // #then
    expect(await liveCharges(tablet)).toEqual(await liveCharges(laptop))
    expect(await liveCharges(phone)).toEqual(await liveCharges(laptop))
  })
})
