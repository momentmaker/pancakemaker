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
