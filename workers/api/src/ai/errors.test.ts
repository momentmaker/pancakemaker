import { describe, it, expect } from 'vitest'
import {
  EditingEndedError,
  HistoryTooLongError,
  InvalidEditError,
  InvalidFilterError,
  isForTheAi,
  NothingSyncedError,
  UnknownBatchError,
} from './errors.js'

describe('isForTheAi', () => {
  it.each([
    new NothingSyncedError(),
    new InvalidFilterError('limit must be a whole number from 1 to 100'),
    new InvalidEditError('amount must be an amount like 1234.56'),
    new UnknownBatchError(),
    new EditingEndedError(),
    new HistoryTooLongError(),
  ])('accepts $name', (error) => {
    expect(isForTheAi(error)).toBe(true)
  })

  it('goes by the name, because the class is lost on the way from the Durable Object', () => {
    // #given
    const error = Object.assign(new Error('amount must be an amount'), { name: 'InvalidEditError' })

    // #then
    expect(isForTheAi(error)).toBe(true)
  })

  it.each([new Error('near "SELECT": syntax error'), 'InvalidEditError', null])(
    'refuses anything else',
    (error) => {
      expect(isForTheAi(error)).toBe(false)
    },
  )
})
