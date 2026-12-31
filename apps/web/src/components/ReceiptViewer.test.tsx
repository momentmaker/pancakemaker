import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PageText } from '../lib/find-amount.js'
import { loadWorker, openPdf, type PdfPage } from '../lib/open-pdf.js'
import type { WaitingReceipt } from '../sync/waiting-receipts.js'
import { ReceiptViewer } from './ReceiptViewer.js'

vi.mock('../lib/open-pdf.js', () => ({ openPdf: vi.fn(), loadWorker: vi.fn() }))

const waiting = (contentType: WaitingReceipt['contentType']): WaitingReceipt => ({
  id: 'one',
  userId: 'someone',
  expenseKey: null,
  contentType,
  bytes: new ArrayBuffer(4),
  createdAt: '2026-12-31T00:00:00.000Z',
})
const PDF = waiting('application/pdf')
const PHOTO = waiting('image/jpeg')
const TOTAL: PageText = {
  text: '$15.96',
  box: { left: 0.8, top: 0.5, width: 0.1, height: 0.02 },
}
const close = vi.fn()

const page = (texts: PageText[] = []): PdfPage => ({
  width: 612,
  height: 792,
  texts: async () => texts,
  draw: vi.fn(() => ({ done: Promise.resolve(), cancel: vi.fn() })),
})

function hasPages(...pages: PdfPage[]): void {
  vi.mocked(openPdf).mockResolvedValue({ pages, close })
}

function show(file: WaitingReceipt, amount: number | null = null): ReturnType<typeof render> {
  return render(<ReceiptViewer id="one" waiting={file} alt="Receipt from Cafe" amount={amount} />)
}

const enlarge = (): Promise<HTMLElement> =>
  screen.findByRole('button', { name: 'Receipt from Cafe, full size' })

const marks = (): HTMLElement[] => screen.queryAllByTestId('amount-mark')

beforeEach(() => {
  URL.createObjectURL = vi.fn(() => 'blob:receipt')
  URL.revokeObjectURL = vi.fn()
  close.mockClear()
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('ReceiptViewer', () => {
  it('draws every page of a PDF', async () => {
    // #given
    const pages = [page(), page()]
    hasPages(...pages)

    // #when
    show(PDF)
    await enlarge()

    // #then
    await waitFor(() => pages.forEach(({ draw }) => expect(draw).toHaveBeenCalled()))
  })

  it('shows a photo', async () => {
    // #when
    show(PHOTO)

    // #then
    const photo = within(await enlarge()).getByAltText('Receipt from Cafe')
    expect(photo.getAttribute('src')).toBe('blob:receipt')
  })

  it('marks the amount on a PDF', async () => {
    // #given
    hasPages(page([TOTAL]))

    // #when
    show(PDF, 1596)

    // #then
    await waitFor(() => expect(marks()).toHaveLength(1))
    expect(marks()[0].style.top).toBe('50%')
  })

  it('moves the mark when the amount changes', async () => {
    // #given
    hasPages(page([TOTAL]))
    const { rerender } = show(PDF, 1596)
    await waitFor(() => expect(marks()).toHaveLength(1))

    // #when
    rerender(<ReceiptViewer id="one" waiting={PDF} alt="Receipt from Cafe" amount={1500} />)

    // #then
    expect(marks()).toHaveLength(0)
  })

  it('opens the receipt in full size, with a way to open the file itself', async () => {
    // #given
    hasPages(page())
    show(PDF)

    // #when
    fireEvent.click(await enlarge())

    // #then
    const dialog = screen.getByRole('dialog', { hidden: true })
    const link = within(dialog).getByRole('link', { name: 'Open in new tab', hidden: true })
    expect(dialog.getAttribute('aria-label')).toBe('Receipt from Cafe')
    expect(link.getAttribute('href')).toBe('blob:receipt')
  })

  it('closes the full size', async () => {
    // #given
    hasPages(page())
    show(PDF)
    fireEvent.click(await enlarge())

    // #when
    fireEvent.click(screen.getByRole('button', { name: 'Close', hidden: true }))

    // #then
    expect(screen.queryByRole('dialog', { hidden: true })).toBeNull()
  })

  it('still links to a PDF that can’t be shown', async () => {
    // #given
    const failure = new Error('No password given')
    vi.mocked(openPdf).mockRejectedValue(failure)
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})

    // #when
    show(PDF)

    // #then
    const link = await screen.findByRole('link', { name: 'Open PDF' })
    expect(link.getAttribute('href')).toBe('blob:receipt')
    expect(logged).toHaveBeenCalledWith('Couldn’t show the PDF', failure)
  })

  it('says when the viewer can’t be loaded, and tries again once online', async () => {
    // #given
    hasPages(page())
    vi.mocked(loadWorker).mockRejectedValueOnce(new TypeError('Failed to fetch'))
    vi.spyOn(console, 'error').mockImplementation(() => {})
    show(PDF)
    await screen.findByText(/Couldn’t load the PDF viewer/)
    const link = screen.getByRole('link', { name: 'Open PDF' })

    // #when
    fireEvent(window, new Event('online'))

    // #then
    expect(link.getAttribute('href')).toBe('blob:receipt')
    expect(await enlarge()).toBeTruthy()
  })

  it('says when a page couldn’t be drawn', async () => {
    // #given
    const failure = new Error('Out of memory')
    hasPages({ ...page(), draw: () => ({ done: Promise.reject(failure), cancel: () => {} }) })
    vi.spyOn(console, 'error').mockImplementation(() => {})

    // #when
    show(PDF)

    // #then
    expect(await screen.findByText('Couldn’t show this page')).toBeTruthy()
  })

  it('says when a part is missing, and opens the PDF again once online', async () => {
    // #given
    let missData = (): void => {}
    vi.mocked(openPdf).mockImplementationOnce(async (_, onMissingData) => {
      missData = onMissingData
      return { pages: [page()], close }
    })
    show(PDF)
    await enlarge()
    act(() => missData())
    const note = screen.queryByText(/Part of this PDF couldn’t be shown/)
    hasPages(page())

    // #when
    fireEvent(window, new Event('online'))

    // #then
    expect(note).not.toBeNull()
    expect(await enlarge()).toBeTruthy()
    expect(screen.queryByText(/Part of this PDF couldn’t be shown/)).toBeNull()
  })

  it('closes the PDF when it leaves the page', async () => {
    // #given
    hasPages(page())
    const { unmount } = show(PDF)
    await enlarge()

    // #when
    unmount()

    // #then
    expect(close).toHaveBeenCalledOnce()
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:receipt')
  })
})
