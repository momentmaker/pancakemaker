import { beforeEach, describe, expect, it } from 'vitest'
import { getTestDb, setupTestDb } from '../test-utils.js'
import { getPanelForKeptExpenses, getPanelForMovedExpenses } from './group-deletes.js'
import { createPanel, getPanelsByRoute, type PanelRow } from './queries.js'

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

  it('prefers a one-time panel for a delete from an older version', async () => {
    const { db, state } = getTestDb()
    await createPanel(db, state.personalRouteId, 'Trip', 'USD', 5)
    const kept = await getPanelForKeptExpenses(db, daily)
    expect(kept?.name).toBe('Trip')
  })
})
