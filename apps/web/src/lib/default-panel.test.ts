import { describe, expect, it } from 'vitest'
import type { PanelRow } from '../db/queries.js'
import { pickDefaultPanel } from './default-panel.js'

const panel = (id: string, change: Partial<PanelRow>): PanelRow => ({
  id,
  route_id: 'business',
  name: id,
  currency: 'USD',
  sort_order: 0,
  recurrence_type: null,
  is_default: 0,
  is_archived: 0,
  created_at: '',
  updated_at: '',
  ...change,
})
const main = panel('main', { is_default: 1 })
const yen = panel('yen', { currency: 'JPY', sort_order: 2 })

describe('pickDefaultPanel', () => {
  it('uses the default panel when its currency matches', () => {
    expect(pickDefaultPanel([yen, main], 'business', 'USD')?.id).toBe('main')
  })

  it('uses a panel in the receipt’s currency', () => {
    expect(pickDefaultPanel([main, yen], 'business', 'JPY')?.id).toBe('yen')
  })

  it.each([
    ['archived', { is_archived: 1 }],
    ['recurring', { recurrence_type: 'monthly' }],
    ['another route’s', { route_id: 'personal' }],
  ])('skips %s panels', (_name, change) => {
    expect(pickDefaultPanel([main, { ...yen, ...change }], 'business', 'JPY')?.id).toBe('main')
  })

  it.each([
    ['archived', { is_archived: 1 }],
    ['recurring', { recurrence_type: 'monthly' }],
  ])('uses the first one-time panel when the default is %s', (_name, change) => {
    const panels = [{ ...main, ...change }, yen]
    expect(pickDefaultPanel(panels, 'business')?.id).toBe('yen')
  })

  it('picks nothing when every panel is recurring', () => {
    expect(pickDefaultPanel([{ ...main, recurrence_type: 'annual' }], 'business')).toBeUndefined()
  })
})
