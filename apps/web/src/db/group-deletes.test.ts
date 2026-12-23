import { beforeEach, describe, expect, it } from 'vitest'
import { getTestDb, setupTestDb } from '../test-utils.js'
import {
  getPanelForKeptExpenses,
  getPanelForMovedExpenses,
} from '@pancakemaker/ledger/group-deletes'
import { createPanel, getPanelsByRoute, type PanelRow } from '@pancakemaker/ledger/queries'

let daily: PanelRow

beforeEach(async () => {
  const { db, state } = await setupTestDb()
  ;[daily] = await getPanelsByRoute(db, state.personalRouteId)
})

describe('where the expenses of a deleted panel go', () => {
  it('offers no recurring panel to move them to', async () => {
    expect(await getPanelForMovedExpenses(getTestDb().db, daily)).toBeUndefined()
  })

  it('still finds a panel for a delete from an older version', async () => {
    const kept = await getPanelForKeptExpenses(getTestDb().db, daily)
    expect(kept?.name).toBe('Monthly')
  })

  it('uses the default panel for a delete from an older version, as that version did', async () => {
    const { db, state } = getTestDb()
    const trip = await createPanel(db, state.personalRouteId, 'Trip', 'JPY', 5)
    await createPanel(db, state.personalRouteId, 'Old Trip', 'JPY', 6)
    await db.execute('UPDATE panels SET is_archived = 1 WHERE id = ?', [daily.id])
    expect((await getPanelForKeptExpenses(db, trip))?.name).toBe('Daily')
  })
})
