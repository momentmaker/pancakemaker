import { describe, expect, it } from 'vitest'
import type { Bindings } from '../types.js'
import { inboxIsSetUp } from './setup.js'

const ALL = { RECEIPTS: {}, IMAGES: {}, BROWSER: {} } as unknown as Bindings

describe('inboxIsSetUp', () => {
  it('is true with a place for files, Images and a browser', () => {
    expect(inboxIsSetUp(ALL)).toBe(true)
  })

  it.each(['RECEIPTS', 'IMAGES', 'BROWSER'])('is false without %s', (name) => {
    expect(inboxIsSetUp({ ...ALL, [name]: undefined })).toBe(false)
  })
})
