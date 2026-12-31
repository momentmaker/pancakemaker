import {
  getDocument,
  GlobalWorkerOptions,
  type PDFPageProxy,
} from 'pdfjs-dist/legacy/build/pdf.mjs'
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url'
import type { PageText } from './find-amount'
import { textBox } from './text-box'

GlobalWorkerOptions.workerSrc = workerUrl

// iPhones draw nothing on a canvas with more pixels than this.
const MAX_CANVAS_PIXELS = 16_000_000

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

// The site answers with its start page when a file is gone, as after an update.
const isWebPage = (response: Response): boolean =>
  response.headers.get('Content-Type')?.includes('text/html') ?? false

let isWorkerLoaded = false

/** After one failed load of its worker, PDF.js shows no PDF until the page is loaded again. */
export async function loadWorker(): Promise<void> {
  if (isWorkerLoaded) return
  const response = await fetch(workerUrl)
  if (!response.ok || isWebPage(response)) throw new Error('Couldn’t load the PDF worker')
  await response.arrayBuffer()
  isWorkerLoaded = true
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

async function fetchDataFile(filename: string): Promise<Uint8Array> {
  const url = dataUrls.get(filename)
  if (!url) throw new Error(`There is no ${filename}`)
  const response = await fetch(url)
  if (!response.ok || isWebPage(response)) throw new Error(`Couldn’t load ${filename}`)
  return new Uint8Array(await response.arrayBuffer())
}

function toPage(page: PDFPageProxy, checkData: () => void): PdfPage {
  const { width, height } = page.getViewport({ scale: 1 })
  return {
    width,
    height,
    async texts() {
      const viewport = page.getViewport({ scale: 1 })
      const { items } = await page.getTextContent()
      return items.flatMap((item) =>
        'str' in item && item.str.trim() ? [{ text: item.str, box: textBox(item, viewport) }] : [],
      )
    },
    draw(canvas, wantedWidth) {
      const widest = Math.sqrt(MAX_CANVAS_PIXELS * (width / height))
      const viewport = page.getViewport({ scale: Math.min(wantedWidth, widest) / width })
      canvas.width = Math.max(1, Math.floor(viewport.width))
      canvas.height = Math.max(1, Math.floor(viewport.height))
      const task = page.render({ canvas, viewport })
      const done = task.promise
        .then(checkData, (error: unknown) => {
          if (error instanceof Error && error.name === 'RenderingCancelledException') return
          throw error
        })
        // Otherwise the decoded images of every page seen stay in memory.
        .finally(() => page.cleanup())
      return { done, cancel: () => task.cancel() }
    },
  }
}

/** Import this module on demand, because PDF.js is about 2 MB. */
export async function openPdf(file: Blob): Promise<OpenPdf> {
  let dataProblem: unknown = null
  class DataFiles {
    async fetch({ filename }: { filename: string }): Promise<Uint8Array> {
      try {
        return await fetchDataFile(filename)
      } catch (error) {
        dataProblem = error
        throw error
      }
    }
  }
  // PDF.js leaves out what it has no data for, and says that the page is drawn.
  const checkData = (): void => {
    if (dataProblem) throw dataProblem
  }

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
    return { pages: pages.map((page) => toPage(page, checkData)), close }
  } catch (error) {
    close()
    throw error
  }
}
