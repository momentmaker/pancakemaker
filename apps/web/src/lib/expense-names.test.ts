import { describe, expect, it } from 'vitest'
import { matchNames, nameKey } from './expense-names.js'

describe('nameKey', () => {
  it.each([
    ['company endings', 'Example Labs, Inc.', 'examplelabs'],
    ['two endings', 'Example Co., Ltd.', 'Example'],
    ['capitals and accents', 'Café Nord', 'cafe nord'],
    ['spaces and punctuation', 'example-hosting.com', 'Example Hosting com'],
    ['wide letters', 'Ｅｘａｍｐｌｅ', 'example'],
  ])('ignores %s', (_what, one, other) => {
    expect(nameKey(one)).toBe(nameKey(other))
  })

  it.each([
    ['an ending in the middle', 'Example Inc Books', 'Example Books'],
    ['Japanese voicing marks', 'ガス', 'カス'],
    ['other letters', 'Example Labs', 'Example Lab'],
  ])('keeps %s', (_what, one, other) => {
    expect(nameKey(one)).not.toBe(nameKey(other))
  })

  it('keeps a name that is only an ending', () => {
    expect(nameKey('Inc')).toBe('inc')
  })

  it('tells names of only symbols apart', () => {
    expect(new Set(['🍕', '☕', ''].map(nameKey)).size).toBe(3)
    expect(nameKey('Pizza 🍕')).toBe(nameKey('pizza'))
  })

  it.each([null, '', ' ', '—'])('is empty for %j', (description) => {
    expect(nameKey(description)).toBe('')
  })
})

describe('matchNames', () => {
  const areSame = (earlier: string[], later: string[], one: string, other: string): boolean => {
    const groups = matchNames(earlier, later)
    return groups.get(one) === groups.get(other)
  }

  it('puts names with the same key in one group, also within a year', () => {
    const groups = matchNames(['Example Labs', 'Example Labs, Inc.'], ['examplelabs'])
    expect(new Set(groups.values()).size).toBe(1)
  })

  it.each([
    ['after', 'Example Registrar LLC – example.com', 'example.com'],
    ['before', 'Corner Cafe - lunch', 'corner cafe'],
  ])('joins a name with the part %s its dash', (_where, long, short) => {
    expect(areSame([long], [short], long, short)).toBe(true)
    expect(areSame([short], [long], long, short)).toBe(true)
  })

  it('goes by a dash with spaces around it only', () => {
    expect(areSame(['e-bike'], ['bike'], 'e-bike', 'bike')).toBe(false)
  })

  it('joins nothing when two names fit', () => {
    const earlier = ['Example Registrar – a.example', 'Example Registrar – b.example']
    const groups = matchNames(earlier, ['Example Registrar'])
    expect(new Set(groups.values()).size).toBe(3)
  })

  it('joins nothing when one name fits two others', () => {
    const groups = matchNames(
      ['Example Registrar – example.com'],
      ['Example Registrar', 'example.com'],
    )
    expect(new Set(groups.values()).size).toBe(3)
  })

  it('leaves a name alone that both years already have', () => {
    const long = 'Corner Cafe – lunch'
    expect(areSame([long, 'Corner Cafe'], ['Corner Cafe'], long, 'Corner Cafe')).toBe(false)
  })

  it('keeps expenses without a description apart from all names', () => {
    const groups = matchNames(['', '—'], ['', 'Corner Cafe – —'])
    expect(groups.get('')).toBe(groups.get('—'))
    expect(groups.get('Corner Cafe – —')).not.toBe(groups.get(''))
  })
})
