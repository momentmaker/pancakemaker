import { describe, expect, it } from 'vitest'
import { preparePicture } from './prepare-picture.js'
import { createTestImages, testPicture, type TestPictureSize } from './test-media.js'

const KB = 1024

const sizeAfter = async (size: TestPictureSize): Promise<unknown> => {
  const result = await preparePicture(createTestImages().images, testPicture('heic', size))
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
    const { images, conversions } = createTestImages()

    await preparePicture(images, testPicture('png'))

    expect(conversions).toEqual([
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
      const { images, failNext } = createTestImages()
      failNext(step, code)

      expect(await preparePicture(images, testPicture('jpeg'))).toBe('unreadable')
    },
  )

  it.each(steps.flatMap((step) => [9422, undefined].map((code) => [step, code] as const)))(
    'leaves it to another try after the %s error %s',
    async (step, code) => {
      const { images, failNext } = createTestImages()
      failNext(step, code)

      await expect(preparePicture(images, testPicture('jpeg'))).rejects.toThrow('IMAGES_ERROR')
    },
  )
})
