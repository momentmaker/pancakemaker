import { MAX_RECEIPT_BYTES, type ReceiptContentType } from '@pancakemaker/shared'

export const RECEIPT_ACCEPT =
  'image/jpeg,image/png,image/webp,image/heic,image/heif,application/pdf'

const LONG_EDGE = 2000
const TARGET_BYTES = 500 * 1024
const QUALITIES = [0.8, 0.7, 0.6]

export interface PreparedReceipt {
  bytes: ArrayBuffer
  contentType: ReceiptContentType
}

export interface DecodedImage {
  width: number
  height: number
  encode(width: number, height: number, quality: number): Promise<ArrayBuffer>
  close(): void
}

export type DecodeImage = (file: Blob) => Promise<DecodedImage>

export class ReceiptFileError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ReceiptFileError'
  }
}

export const isPdf = ({ name, type }: File): boolean =>
  type === 'application/pdf' || /\.pdf$/i.test(name)

function readBytes(blob: Blob): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as ArrayBuffer)
    reader.onerror = () => reject(reader.error ?? new Error('Could not read the file'))
    reader.readAsArrayBuffer(blob)
  })
}

const decodeInBrowser: DecodeImage = async (file) => {
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
  return {
    width: bitmap.width,
    height: bitmap.height,
    async encode(width, height, quality) {
      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      try {
        const context = canvas.getContext('2d')
        if (!context) throw new Error('This browser can’t resize photos')
        context.fillStyle = '#fff'
        context.fillRect(0, 0, width, height)
        context.imageSmoothingQuality = 'high'
        context.drawImage(bitmap, 0, 0, width, height)
        const blob = await new Promise<Blob | null>((resolve) =>
          canvas.toBlob(resolve, 'image/jpeg', quality),
        )
        if (!blob) throw new Error('This browser can’t save photos as JPEG')
        return readBytes(blob)
      } finally {
        // iPhones cap the memory of all canvases together, and don’t free it promptly.
        canvas.width = 0
        canvas.height = 0
      }
    },
    close: () => bitmap.close(),
  }
}

async function shrink(file: File, decode: DecodeImage): Promise<PreparedReceipt> {
  let image: DecodedImage
  try {
    image = await decode(file)
  } catch {
    const isHeic = /\.hei[cf]$/i.test(file.name) || /^image\/hei[cf]/.test(file.type)
    throw new ReceiptFileError(
      isHeic ? 'Save this photo as a JPEG and try again' : 'Use a JPEG, PNG, WebP or PDF file',
    )
  }
  try {
    const scale = Math.min(1, LONG_EDGE / Math.max(image.width, image.height))
    const width = Math.max(1, Math.round(image.width * scale))
    const height = Math.max(1, Math.round(image.height * scale))
    let bytes = await image.encode(width, height, QUALITIES[0])
    for (const quality of QUALITIES.slice(1)) {
      if (bytes.byteLength <= TARGET_BYTES) break
      bytes = await image.encode(width, height, quality)
    }
    return { bytes, contentType: 'image/jpeg' }
  } finally {
    image.close()
  }
}

export async function prepareReceiptFile(
  file: File,
  decode: DecodeImage = decodeInBrowser,
): Promise<PreparedReceipt> {
  if (file.size === 0) throw new ReceiptFileError('This file is empty')
  if (!isPdf(file)) return shrink(file, decode)
  if (file.size > MAX_RECEIPT_BYTES) throw new ReceiptFileError('PDFs can be up to 5 MB')
  return { bytes: await readBytes(file), contentType: 'application/pdf' }
}
