const DEFAULT_SIZE = { width: 1200, height: 1600, bytes: [1000, 900, 800] }
const QUALITIES = [80, 70, 60]

const SIGNATURES = {
  jpeg: [0xff, 0xd8, 0xff, 0xe0],
  png: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
  gif: [...Buffer.from('GIF89a')],
  webp: [...Buffer.from('RIFF\0\0\0\0WEBP')],
  heic: [...Buffer.from('\0\0\0\x18ftypheic')],
}

export type TestPictureType = keyof typeof SIGNATURES

export interface TestPictureSize {
  width?: number
  height?: number
  /** Of the JPEG at quality 80, 70 and 60. */
  bytes?: number[]
}

/** The first bytes of a real picture, followed by its size as JSON. */
export function testPicture(type: TestPictureType, size: TestPictureSize = {}): Uint8Array {
  return new Uint8Array([...SIGNATURES[type], ...Buffer.from(JSON.stringify(size))])
}

export const testPdf = (content = 'Total 5.00'): Uint8Array =>
  new TextEncoder().encode(`%PDF-1.7\n${content}`)

export interface TestImages {
  images: ImagesBinding
  /** What each conversion asked for. */
  conversions: { transform: ImageTransform; output: ImageOutputOptions }[]
  failNext(step: 'info' | 'output', code?: number): void
}

const isTestPicture = (bytes: Uint8Array): boolean =>
  Object.values(SIGNATURES).some((signature) => signature.every((byte, i) => bytes[i] === byte))

async function sizeOf(stream: ReadableStream<Uint8Array>): Promise<Required<TestPictureSize>> {
  const bytes = new Uint8Array(await new Response(stream).arrayBuffer())
  if (!isTestPicture(bytes)) throw Object.assign(new Error('IMAGES_ERROR'), { code: 9412 })
  const content = Buffer.from(bytes).toString()
  return { ...DEFAULT_SIZE, ...JSON.parse(content.slice(content.indexOf('{'))) }
}

/** Stands in for Cloudflare Images. A JPEG that it makes has the asked size and the signature. */
export function createTestImages(): TestImages {
  const conversions: TestImages['conversions'] = []
  let failure: { step: string; error: Error } | null = null
  const failAt = (step: string): void => {
    if (failure?.step !== step) return
    const { error } = failure
    failure = null
    throw error
  }
  const images = {
    info: async (stream: ReadableStream<Uint8Array>) => {
      failAt('info')
      const { width, height } = await sizeOf(stream)
      return { format: 'image/jpeg', fileSize: 1, width, height }
    },
    input: (stream: ReadableStream<Uint8Array>) => ({
      transform: (transform: ImageTransform) => ({
        output: async (output: ImageOutputOptions) => {
          failAt('output')
          conversions.push({ transform, output })
          const { bytes } = await sizeOf(stream)
          const jpeg = new Uint8Array(bytes[QUALITIES.indexOf(output.quality ?? 0)])
          jpeg.set(SIGNATURES.jpeg)
          return { response: () => new Response(jpeg) }
        },
      }),
    }),
  } as unknown as ImagesBinding
  return {
    images,
    conversions,
    failNext: (step, code) => {
      failure = { step, error: Object.assign(new Error('IMAGES_ERROR'), code ? { code } : {}) }
    },
  }
}

export interface TestBrowser {
  browser: BrowserRun
  /** What each call asked for. */
  prints: BrowserRunPDFOptions[]
  failNext(status: number, body?: string): void
}

/** Stands in for Browser Run. The PDF that it makes contains the page. */
export function createTestBrowser(): TestBrowser {
  const prints: BrowserRunPDFOptions[] = []
  let failure: Response | null = null
  const browser = {
    quickAction: async (_action: 'pdf', options: BrowserRunPDFOptions) => {
      prints.push(options)
      const answer = failure ?? new Response(testPdf('html' in options ? options.html : ''))
      failure = null
      return answer
    },
  } as unknown as BrowserRun
  return {
    browser,
    prints,
    failNext: (status, body = '{"success":false}') => {
      failure = new Response(body, { status })
    },
  }
}
