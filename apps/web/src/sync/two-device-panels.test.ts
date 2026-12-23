import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { changePanel } from '@pancakemaker/ledger/panel-changes'
import { logSyncEntry, type PanelRow } from '@pancakemaker/ledger/queries'
import { nextMoment, setUpFakeServer, signedInDevice, sync, USER } from './test-devices.js'
import type { Device } from './test-devices.js'

async function personalPanels(device: Device): Promise<PanelRow[]> {
  return device.db.query<PanelRow>(
    `SELECT p.* FROM panels p JOIN routes r ON r.id = p.route_id
     WHERE r.type = 'personal' ORDER BY p.id`,
  )
}

async function settings(device: Device): Promise<unknown[]> {
  return (await personalPanels(device)).map(({ id, name, is_default, is_archived }) => ({
    id,
    name,
    is_default,
    is_archived,
  }))
}

beforeEach(() => {
  setUpFakeServer()
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('panel settings on two devices', () => {
  it.each([
    { name: 'a new name', changes: { name: 'Trips' } },
    { name: 'archiving', changes: { is_archived: 1 } },
    { name: 'a new default', changes: { is_default: 1 } },
  ])('shows $name on the other device', async ({ changes }) => {
    // #given
    const laptop = await signedInDevice()
    const phone = await signedInDevice()
    const panel = (await personalPanels(laptop)).find((p) => p.is_default === 0)!

    // #when
    await changePanel(laptop.db, USER.id, panel.id, changes)
    await sync(laptop)
    await sync(phone)

    // #then
    expect((await personalPanels(phone)).find((p) => p.id === panel.id)).toMatchObject(changes)
    expect(await settings(phone)).toEqual(await settings(laptop))
  })

  it('keeps one default panel for each route', async () => {
    // #given
    const laptop = await signedInDevice()
    const phone = await signedInDevice()
    const panel = (await personalPanels(laptop)).find((p) => p.is_default === 0)!

    // #when
    await changePanel(laptop.db, USER.id, panel.id, { is_default: 1 })
    await sync(laptop)
    await sync(phone)

    // #then
    for (const device of [laptop, phone]) {
      expect(
        await device.db.query('SELECT SUM(is_default) AS defaults FROM panels GROUP BY route_id'),
      ).toEqual([{ defaults: 1 }, { defaults: 1 }])
    }
  })

  it('applies a change that an older version sent without the panel ID', async () => {
    // #given
    const laptop = await signedInDevice()
    const [panel] = await personalPanels(laptop)
    await laptop.db.execute("UPDATE panels SET name = 'Trips' WHERE id = ?", [panel.id])
    await logSyncEntry(laptop.db, USER.id, 'panels', panel.id, 'update', { name: 'Trips' })
    await sync(laptop)
    await nextMoment()

    // #when
    const phone = await signedInDevice()

    // #then
    expect(await settings(phone)).toContainEqual(
      expect.objectContaining({ id: panel.id, name: 'Trips' }),
    )
  })
})
