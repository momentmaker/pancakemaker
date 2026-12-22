import { describe, expect, it } from 'vitest'
import { prepareReceiptFile, type DecodeImage } from './receipt-image.js'

interface Encoded {
  width: number
  height: number
  quality: number
}

function camera(
  width: number,
  height: number,
  bytesAt: (quality: number) => number,
): { decode: DecodeImage; encoded: Encoded[] } {
  const encoded: Encoded[] = []
  const decode: DecodeImage = async () => ({
    width,
    height,
    encode: async (w, h, quality) => {
      encoded.push({ width: w, height: h, quality })
      return new Uint8Array(bytesAt(quality)).buffer
    },
    close: () => {},
  })
  return { decode, encoded }
}

const photo = new File(['photo'], 'photo.jpg', { type: 'image/jpeg' })
const pdf = (size: number): File =>
  new File(['%PDF-1.7', new Uint8Array(Math.max(0, size - 8))], 'bill.pdf', {
    type: 'application/pdf',
  })

describe('prepareReceiptFile', () => {
  it('fits a photo within 2000 px and saves it as a JPEG', async () => {
    // #given
    const { decode, encoded } = camera(3000, 4000, () => 300_000)

    // #when
    const prepared = await prepareReceiptFile(photo, decode)

    // #then
    expect(encoded).toEqual([{ width: 1500, height: 2000, quality: 0.8 }])
    expect(prepared.contentType).toBe('image/jpeg')
  })

  it('does not enlarge a small photo', async () => {
    // #given
    const { decode, encoded } = camera(800, 600, () => 50_000)

    // #when
    await prepareReceiptFile(photo, decode)

    // #then
    expect(encoded[0]).toMatchObject({ width: 800, height: 600 })
  })

  it('lowers the quality until the file is under 500 KB', async () => {
    // #given
    const { decode, encoded } = camera(3000, 4000, (q) => (q > 0.65 ? 600_000 : 400_000))

    // #when
    await prepareReceiptFile(photo, decode)

    // #then
    expect(encoded.map((e) => e.quality)).toEqual([0.8, 0.7, 0.6])
  })

  it('keeps the lowest quality when a photo is still over 500 KB', async () => {
    // #given
    const { decode } = camera(3000, 4000, () => 900_000)

    // #then
    expect((await prepareReceiptFile(photo, decode)).bytes.byteLength).toBe(900_000)
  })

  it('explains what to do with a HEIC the browser cannot open', async () => {
    // #given
    const heic = new File(['x'], 'IMG_1.HEIC', { type: '' })
    const decode: DecodeImage = () => Promise.reject(new Error('unsupported'))

    // #then
    await expect(prepareReceiptFile(heic, decode)).rejects.toThrow(
      'Save this photo as a JPEG and try again',
    )
  })

  it('stores a PDF unchanged', async () => {
    // #when
    const prepared = await prepareReceiptFile(pdf(1000))

    // #then
    expect(prepared.contentType).toBe('application/pdf')
    expect(prepared.bytes.byteLength).toBe(1000)
  })

  it('refuses a PDF over 5 MB', async () => {
    await expect(prepareReceiptFile(pdf(5 * 1024 * 1024 + 1))).rejects.toThrow('5 MB')
  })

  it('refuses an empty file', async () => {
    await expect(prepareReceiptFile(new File([], 'empty.pdf'))).rejects.toThrow('empty')
  })
})
