const MAX_SIDE = 2000
const MIN_SIDE = 300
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

export type PreparedPicture = ArrayBuffer | 'small' | 'unreadable'

export async function preparePicture(
  images: ImagesBinding,
  bytes: Uint8Array,
): Promise<PreparedPicture> {
  try {
    const info = await images.info(streamOf(bytes))
    if (!('width' in info)) return 'unreadable'
    if (info.width < MIN_SIDE && info.height < MIN_SIDE) return 'small'
    let jpeg = await toJpeg(images, bytes, QUALITIES[0])
    for (const quality of QUALITIES.slice(1)) {
      if (jpeg.byteLength <= TARGET_BYTES) break
      jpeg = await toJpeg(images, bytes, quality)
    }
    return jpeg
  } catch (error) {
    if (isFileError(error)) return 'unreadable'
    throw error
  }
}
