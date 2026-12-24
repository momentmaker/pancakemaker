import { beforeEach, describe, expect, it } from 'vitest'
import { createTestD1 } from '../test-d1.js'
import type { Bindings } from '../types.js'
import { isPhoto, preparePicture, type PreparedPicture } from './prepare-picture.js'
import type { InboxBindings } from './setup.js'
import {
  createTestImages,
  testPicture,
  type TestImages,
  type TestPictureSize,
} from './test-media.js'

const KB = 1024
const NOW = new Date('2026-12-24T10:00:00Z')
const TOMORROW = new Date('2026-12-25T00:00:00Z')

let images: TestImages
let env: InboxBindings

beforeEach(() => {
  images = createTestImages()
  env = { DB: createTestD1().db, IMAGES: images.images } as Bindings as InboxBindings
})

const prepare = (picture: Uint8Array, userId = 'user-1', now = NOW): Promise<PreparedPicture> =>
  preparePicture(env, userId, picture, now)

const sizeAfter = async (size: TestPictureSize): Promise<unknown> => {
  const result = await prepare(testPicture('heic', size))
  return typeof result === 'string' ? result : result.byteLength
}

describe('preparePicture', () => {
  it.each([
    [299, 299],
    [16, 16],
  ])('takes %i by %i pixels for a logo', async (width, height) => {
    expect(await sizeAfter({ width, height })).toBe('small')
  })

  it.each([
    [300, 299],
    [299, 300],
    [180, 1400],
  ])('keeps a receipt of %i by %i pixels', async (width, height) => {
    expect(await sizeAfter({ width, height, bytes: [50 * KB, 40, 30] })).toBe(50 * KB)
  })

  it.each([
    ['80 if it’s at most 500 KB', [500 * KB, 2, 1], 500 * KB],
    ['70 if 80 is too large', [500 * KB + 1, 400 * KB, 1], 400 * KB],
    ['60 if 70 is too large', [900 * KB, 600 * KB, 450 * KB], 450 * KB],
    ['60 at any size', [900 * KB, 800 * KB, 700 * KB], 700 * KB],
  ])('uses quality %s', async (_, bytes, expected) => {
    expect(await sizeAfter({ bytes })).toBe(expected)
  })

  it('asks for a JPEG of at most 2,000 pixels a side on white, and never a larger one', async () => {
    await prepare(testPicture('png'))

    expect(images.conversions).toEqual([
      {
        transform: { width: 2000, height: 2000, fit: 'scale-down' },
        output: { format: 'image/jpeg', quality: 80, background: '#ffffff' },
      },
    ])
  })

  const FILE_ERRORS = [9402, 9412, 9413, 9516, 9520, 9523]
  const steps = ['info', 'output'] as const

  it.each(steps.flatMap((step) => FILE_ERRORS.map((code) => [step, code] as const)))(
    'says that a file is unreadable after the %s error %i',
    async (step, code) => {
      images.failNext(step, code)

      expect(await prepare(testPicture('jpeg'))).toBe('unreadable')
    },
  )

  it.each(steps.flatMap((step) => [9422, undefined].map((code) => [step, code] as const)))(
    'leaves it to another try after the %s error %s',
    async (step, code) => {
      images.failNext(step, code)

      await expect(prepare(testPicture('jpeg'))).rejects.toThrow('IMAGES_ERROR')
    },
  )

  describe('after 100 pictures of one person in a day', () => {
    beforeEach(async () => {
      for (let i = 0; i < 100; i++) await prepare(testPicture('jpeg'))
    })

    it('leaves the next one to another try, without converting it', async () => {
      await expect(prepare(testPicture('jpeg'))).rejects.toThrow('today’s pictures are used up')
      expect(images.conversions).toHaveLength(100)
    })

    it('still converts those of others', async () => {
      await expect(prepare(testPicture('jpeg'), 'user-2')).resolves.toBeInstanceOf(ArrayBuffer)
    })

    it('converts the person’s again the next day', async () => {
      await expect(prepare(testPicture('jpeg'), 'user-1', TOMORROW)).resolves.toBeInstanceOf(
        ArrayBuffer,
      )
    })
  })

  it('doesn’t count logos', async () => {
    for (let i = 0; i < 100; i++) await prepare(testPicture('png', { width: 16, height: 16 }))

    await expect(prepare(testPicture('jpeg'))).resolves.toBeInstanceOf(ArrayBuffer)
  })
})

describe('isPhoto', () => {
  const check = (width: number, height: number): Promise<boolean> =>
    isPhoto(images.images, testPicture('jpeg', { width, height }))

  it.each([
    [640, 480],
    [480, 640],
    [3024, 4032],
  ])('is true for %i by %i pixels', async (width, height) => {
    expect(await check(width, height)).toBe(true)
  })

  it.each([
    [1200, 300],
    [600, 600],
    [640, 479],
    [16, 16],
  ])('is false for a logo or banner of %i by %i pixels', async (width, height) => {
    expect(await check(width, height)).toBe(false)
  })

  it('is false for a picture that can’t be read', async () => {
    images.failNext('info', 9412)

    expect(await check(3024, 4032)).toBe(false)
  })

  it('leaves it to another try after an error of Images', async () => {
    images.failNext('info')

    await expect(check(3024, 4032)).rejects.toThrow('IMAGES_ERROR')
  })
})
