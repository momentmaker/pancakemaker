import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createBackup, restoreBackup } from '../db/backup.js'
import { getTagsForExpenses } from '@pancakemaker/ledger/lenses'
import { saveNewExpense } from '@pancakemaker/ledger/save-expense'
import {
  localDevice,
  setUpFakeServer,
  signedInDevice,
  signIn,
  sync,
  USER,
  type Device,
} from './test-devices.js'

async function saveTagged(device: Device): Promise<string> {
  const [user] = await device.db.query<{ id: string }>('SELECT id FROM users')
  const [place] = await device.db.query<{ panel: string; category: string }>(
    `SELECT p.id AS panel, c.id AS category FROM panels p JOIN categories c ON c.route_id = p.route_id
     WHERE p.is_default = 1 LIMIT 1`,
  )
  const { id } = await saveNewExpense(device.db, user.id, {
    panelId: place.panel,
    categoryId: place.category,
    amount: 100,
    currency: 'USD',
    date: '2026-01-05',
    description: 'desk +deductible',
  })
  return id
}

async function tagsOf(device: Device, id: string): Promise<string[] | undefined> {
  return (await getTagsForExpenses(device.db, [id])).get(id)
}

beforeEach(() => {
  setUpFakeServer()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('tags on another device', () => {
  it('shows a tag added before signing in to an existing account', async () => {
    // #given
    const laptop = await signedInDevice()
    const phone = await localDevice()
    const expense = await saveTagged(phone)

    // #when
    await signIn(phone)
    await sync(laptop)

    // #then
    expect(await tagsOf(phone, expense)).toEqual(['deductible'])
    expect(await tagsOf(laptop, expense)).toEqual(['deductible'])
  })

  it('shows a tag added before the first sign-in to a new account', async () => {
    // #given
    const laptop = await localDevice()
    const expense = await saveTagged(laptop)
    await signIn(laptop)

    // #when
    const phone = await signedInDevice()

    // #then
    expect(await tagsOf(phone, expense)).toEqual(['deductible'])
  })

  it('shows a tag restored from a backup', async () => {
    // #given
    const old = await localDevice()
    const expense = await saveTagged(old)
    const backup = await createBackup(old.db)
    const laptop = await signedInDevice()
    const phone = await signedInDevice()

    // #when
    const summary = await restoreBackup(laptop.db, USER.id, backup)
    await sync(laptop)
    await sync(phone)

    // #then
    expect(summary.tagsRestored).toBe(1)
    expect(await tagsOf(laptop, expense)).toEqual(['deductible'])
    expect(await tagsOf(phone, expense)).toEqual(['deductible'])
  })
})
