import { describe, expect, it } from 'vitest'
import { derivedId } from './derived-id.js'
import { recurringCopyId } from './recurring-generator.js'

describe('derivedId', () => {
  it('keeps the id devices already gave a recurring copy', async () => {
    // #given
    const series = 'series-rent'

    // #when
    const id = await recurringCopyId(series, '2026-02-01')

    // #then
    expect(id).toBe('e5ddbbd3-6671-5fb2-b926-b493cb4fbf7c')
  })

  it('is the id of a recurring copy for its series and date', async () => {
    // #given
    const text = 'series-rent:2026-02-01'

    // #when
    const id = await derivedId(text)

    // #then
    expect(id).toBe('e5ddbbd3-6671-5fb2-b926-b493cb4fbf7c')
  })
})
