import {
  getDocument,
  GlobalWorkerOptions,
  type PDFPageProxy,
  type PageViewport,
} from 'pdfjs-dist/legacy/build/pdf.mjs'
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'
import type { Box, PageText } from './find-amount'

GlobalWorkerOptions.workerSrc = workerUrl

// iPhones draw nothing on a canvas with more pixels than this.
const MAX_CANVAS_PIXELS = 16_000_000
/** How far letters reach below and above their baseline, as parts of the font size. */
const DESCENT = 0.25
const ASCENT = 0.95

export interface PdfDrawing {
  done: Promise<void>
  cancel: () => void
}

export interface PdfPage {
  width: number
  height: number
  texts: () => Promise<PageText[]>
  draw: (canvas: HTMLCanvasElement, width: number) => PdfDrawing
}

export interface OpenPdf {
  pages: PdfPage[]
  close: () => void
}

// Asian fonts, symbols and scanned pages need these. Each is loaded only when a PDF uses it.
const dataUrls = new Map(
  Object.entries(
    import.meta.glob<string>(
      [
        '../../../../node_modules/pdfjs-dist/cmaps/*.bcmap',
        '../../../../node_modules/pdfjs-dist/standard_fonts/Foxit{Symbol,Dingbats}.pfb',
        '../../../../node_modules/pdfjs-dist/wasm/{jbig2,openjpeg}.wasm',
      ],
      { query: '?url&no-inline', import: 'default', eager: true },
    ),
  ).map(([path, url]) => [path.slice(path.lastIndexOf('/') + 1), url]),
)

class DataFiles {
  async fetch({ filename }: { filename: string }): Promise<Uint8Array> {
    const url = dataUrls.get(filename)
    if (!url) throw new Error(`There is no ${filename}`)
    const response = await fetch(url)
    if (!response.ok) throw new Error(`Couldn’t load ${filename}: ${response.status}`)
    return new Uint8Array(await response.arrayBuffer())
  }
}

interface TextRun {
  transform: number[]
  width: number
  height: number
}

function boxOf({ transform, width, height }: TextRun, viewport: PageViewport): Box {
  const [x, baseline] = transform.slice(4)
  const [x1, y1] = viewport.convertToViewportPoint(x, baseline - height * DESCENT)
  const [x2, y2] = viewport.convertToViewportPoint(x + width, baseline + height * ASCENT)
  return {
    left: Math.min(x1, x2) / viewport.width,
    top: Math.min(y1, y2) / viewport.height,
    width: Math.abs(x2 - x1) / viewport.width,
    height: Math.abs(y2 - y1) / viewport.height,
  }
}

function toPage(page: PDFPageProxy): PdfPage {
  const { width, height } = page.getViewport({ scale: 1 })
  return {
    width,
    height,
    async texts() {
      const viewport = page.getViewport({ scale: 1 })
      const { items } = await page.getTextContent()
      return items.flatMap((item) =>
        'str' in item && item.str.trim() ? [{ text: item.str, box: boxOf(item, viewport) }] : [],
      )
    },
    draw(canvas, wantedWidth) {
      const widest = Math.sqrt(MAX_CANVAS_PIXELS * (width / height))
      const viewport = page.getViewport({ scale: Math.min(wantedWidth, widest) / width })
      canvas.width = Math.max(1, Math.floor(viewport.width))
      canvas.height = Math.max(1, Math.floor(viewport.height))
      const task = page.render({ canvas, viewport })
      const done = task.promise.catch((error: unknown) => {
        if (error instanceof Error && error.name === 'RenderingCancelledException') return
        throw error
      })
      return { done, cancel: () => task.cancel() }
    },
  }
}

/** Import this module on demand, because PDF.js is about 2 MB. */
export async function openPdf(file: Blob): Promise<OpenPdf> {
  const loading = getDocument({
    data: await file.arrayBuffer(),
    BinaryDataFactory: DataFiles,
    useWorkerFetch: false,
  })
  const close = (): void => {
    loading.destroy().catch((error: unknown) => console.error('Couldn’t close the PDF', error))
  }
  try {
    const pdf = await loading.promise
    const numbers = Array.from({ length: pdf.numPages }, (_, index) => index + 1)
    const pages = await Promise.all(numbers.map((number) => pdf.getPage(number)))
    return { pages: pages.map(toPage), close }
  } catch (error) {
    close()
    throw error
  }
}
