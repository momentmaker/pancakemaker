import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useTurns } from '../hooks/useTurns.js'
import { openPdf, type OpenPdf } from '../lib/open-pdf.js'
import { downloadReceiptFile } from '../sync/receipt-api.js'
import type { WaitingReceipt } from '../sync/waiting-receipts.js'
import { ReceiptThumbnail } from './ReceiptThumbnail.js'

vi.mock('../lib/open-pdf.js', () => ({ openPdf: vi.fn(), loadWorker: async () => {} }))
vi.mock('../sync/receipt-api.js', () => ({ downloadReceiptFile: vi.fn() }))

const waiting = (id: string, contentType: WaitingReceipt['contentType']): WaitingReceipt => ({
  id,
  userId: 'someone',
  expenseKey: null,
  contentType,
  bytes: new ArrayBuffer(4),
  createdAt: '2026-12-31T00:00:00.000Z',
})

function List({ files }: { files: WaitingReceipt[] }): ReactNode {
  const inTurn = useTurns()
  return files.map((file) => (
    <ReceiptThumbnail key={file.id} id={file.id} waiting={file} inTurn={inTurn} />
  ))
}

function Stored(): ReactNode {
  return <ReceiptThumbnail id="stored" inTurn={useTurns()} />
}

function pdfWith(done: Promise<void>): OpenPdf & { drawn: string[] } {
  const drawn: string[] = []
  const page = (name: string): OpenPdf['pages'][number] => ({
    width: 612,
    height: 792,
    texts: async () => [],
    draw: () => {
      drawn.push(name)
      return { done, cancel: () => {} }
    },
  })
  return { drawn, pages: [page('first'), page('second')], close: vi.fn() }
}

const picture = (): HTMLElement | null => screen.queryByTestId('receipt-picture')
const settle = (): Promise<void> => act(() => new Promise((resolve) => setTimeout(resolve, 20)))

beforeEach(() => {
  URL.createObjectURL = vi.fn(() => 'blob:receipt')
  URL.revokeObjectURL = vi.fn()
  vi.mocked(downloadReceiptFile).mockReset()
  vi.mocked(openPdf).mockReset()
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('ReceiptThumbnail', () => {
  it('shows a photo', async () => {
    // #when
    render(<List files={[waiting('one', 'image/jpeg')]} />)

    // #then
    await waitFor(() => expect(picture()?.getAttribute('src')).toBe('blob:receipt'))
  })

  it('draws the first page of a PDF and closes it', async () => {
    // #given
    const pdf = pdfWith(Promise.resolve())
    vi.mocked(openPdf).mockResolvedValue(pdf)

    // #when
    render(<List files={[waiting('one', 'application/pdf')]} />)

    // #then
    await waitFor(() => expect(pdf.close).toHaveBeenCalledOnce())
    expect(pdf.drawn).toEqual(['first'])
    expect(picture()?.hidden).toBe(false)
  })

  it('opens one PDF at a time', async () => {
    // #given
    let finish = (): void => {}
    const first = pdfWith(new Promise((resolve) => (finish = resolve)))
    vi.mocked(openPdf).mockResolvedValueOnce(first).mockResolvedValue(pdfWith(Promise.resolve()))
    render(<List files={[waiting('one', 'application/pdf'), waiting('two', 'application/pdf')]} />)
    await waitFor(() => expect(first.drawn).toHaveLength(1))
    await settle()
    const openedBefore = vi.mocked(openPdf).mock.calls.length

    // #when
    finish()

    // #then
    expect(openedBefore).toBe(1)
    await waitFor(() => expect(openPdf).toHaveBeenCalledTimes(2))
  })

  it('goes on with the next one when a PDF can’t be shown', async () => {
    // #given
    const next = pdfWith(Promise.resolve())
    vi.mocked(openPdf).mockRejectedValueOnce(new Error('No password given')).mockResolvedValue(next)
    vi.spyOn(console, 'error').mockImplementation(() => {})

    // #when
    render(<List files={[waiting('one', 'application/pdf'), waiting('two', 'application/pdf')]} />)

    // #then
    await waitFor(() => expect(next.drawn).toEqual(['first']))
  })

  it('shows no picture of a PDF with a part missing', async () => {
    // #given
    const pdf = pdfWith(Promise.resolve())
    vi.mocked(openPdf).mockImplementation(async (_, onMissingData) => {
      onMissingData()
      return pdf
    })

    // #when
    render(<List files={[waiting('one', 'application/pdf')]} />)

    // #then
    await waitFor(() => expect(pdf.close).toHaveBeenCalled())
    await settle()
    expect(picture()?.hidden).toBe(true)
  })

  it('loads nothing before it is near the screen', async () => {
    // #given
    let report: IntersectionObserverCallback = () => {}
    class Observer {
      constructor(callback: IntersectionObserverCallback) {
        report = callback
      }
      observe(): void {}
      disconnect(): void {}
    }
    vi.stubGlobal('IntersectionObserver', Observer)
    vi.mocked(downloadReceiptFile).mockResolvedValue({ success: true, data: new Blob(['file']) })
    render(<Stored />)
    await settle()
    const loadedBefore = vi.mocked(downloadReceiptFile).mock.calls.length

    // #when
    act(() =>
      report([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver),
    )

    // #then
    expect(loadedBefore).toBe(0)
    await waitFor(() => expect(picture()?.getAttribute('src')).toBe('blob:receipt'))
  })

  it('tries again once online when the file couldn’t be loaded', async () => {
    // #given
    vi.mocked(downloadReceiptFile)
      .mockResolvedValueOnce({ success: false, error: 'Network error' })
      .mockResolvedValue({ success: true, data: new Blob(['file']) })
    render(<Stored />)
    await settle()
    const shownBefore = picture()?.getAttribute('src')

    // #when
    act(() => void window.dispatchEvent(new Event('online')))

    // #then
    expect(shownBefore).toBeFalsy()
    await waitFor(() => expect(picture()?.getAttribute('src')).toBe('blob:receipt'))
  })
})
