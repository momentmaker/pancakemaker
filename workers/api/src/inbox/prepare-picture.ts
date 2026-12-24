import { day, take } from '../lib/scan-usage.js'
import type { InboxBindings } from './setup.js'

type Size = Record<'width' | 'height', number>

const SCOPE = 'inbox-pictures'
const PICTURES_PER_PERSON = 100
const MAX_SIDE = 2000
const MIN_SIDE = 300
// What a phone calls a medium photo.
const PHOTO = { long: 640, short: 480 }
const TARGET_BYTES = 500 * 1024
const QUALITIES = [80, 70, 60]
// Too large, not a picture, or damaged: a new try can’t help.
const FILE_ERRORS = new Set([9402, 9412, 9413, 9516, 9520, 9523])

const streamOf = (bytes: Uint8Array): ReadableStream<Uint8Array> => new Response(bytes).body!

const isFileError = (error: unknown): boolean =>
  error instanceof Error && FILE_ERRORS.has((error as Error & { code?: number }).code ?? 0)

async function toJpeg(
  images: ImagesBinding,
  bytes: Uint8Array,
  quality: number,
): Promise<ArrayBuffer> {
  const result = await images
    .input(streamOf(bytes))
    .transform({ width: MAX_SIDE, height: MAX_SIDE, fit: 'scale-down' })
    .output({ format: 'image/jpeg', quality, background: '#ffffff' })
  return result.response().arrayBuffer()
}

async function sizeOf(images: ImagesBinding, bytes: Uint8Array): Promise<Size | null> {
  try {
    const info = await images.info(streamOf(bytes))
    return 'width' in info ? info : null
  } catch (error) {
    if (isFileError(error)) return null
    throw error
  }
}

/** Whether a picture in the text of an email is large enough for a photo, so not a logo or banner. */
export async function isPhoto(images: ImagesBinding, bytes: Uint8Array): Promise<boolean> {
  const size = await sizeOf(images, bytes)
  if (!size) return false
  const { width, height } = size
  return Math.max(width, height) >= PHOTO.long && Math.min(width, height) >= PHOTO.short
}

export type PreparedPicture = ArrayBuffer | 'small' | 'unreadable'

export async function preparePicture(
  { DB, IMAGES }: InboxBindings,
  userId: string,
  bytes: Uint8Array,
  now: Date,
): Promise<PreparedPicture> {
  const size = await sizeOf(IMAGES, bytes)
  if (!size) return 'unreadable'
  if (size.width < MIN_SIDE && size.height < MIN_SIDE) return 'small'
  if (!(await take(DB, `${SCOPE}:${userId}`, day(now), PICTURES_PER_PERSON))) {
    throw new Error('Inbox: today’s pictures are used up')
  }
  try {
    let jpeg = await toJpeg(IMAGES, bytes, QUALITIES[0])
    for (const quality of QUALITIES.slice(1)) {
      if (jpeg.byteLength <= TARGET_BYTES) break
      jpeg = await toJpeg(IMAGES, bytes, quality)
    }
    return jpeg
  } catch (error) {
    if (isFileError(error)) return 'unreadable'
    throw error
  }
}
