import { useEffect, useState } from 'react'
import type { PdfPage } from '../lib/open-pdf'
import { getStoredToken } from '../sync/api-client'
import { downloadReceiptFile } from '../sync/receipt-api'
import type { WaitingReceipt } from '../sync/waiting-receipts'

export type ReceiptFile =
  | { kind: 'loading' }
  | { kind: 'unavailable'; message: string }
  | { kind: 'photo'; url: string }
  | { kind: 'pdf'; url: string; pages: PdfPage[] }
  /** A PDF that isn't drawn here, such as one with a password. */
  | { kind: 'link'; url: string; message: string }

const LOADING: ReceiptFile = { kind: 'loading' }
const NO_VIEWER = 'Couldn’t load the PDF viewer. Check your connection or reload the page.'

function unavailableMessage(status: number | undefined): string {
  if (status === 404) return 'File not on this account'
  if (!getStoredToken()) return 'Sign in to see this receipt'
  return 'Connect to the internet to see this receipt'
}

export function useReceiptFile(id: string, waiting: WaitingReceipt | undefined): ReceiptFile {
  const [file, setFile] = useState<ReceiptFile>(LOADING)
  const [attempt, setAttempt] = useState(0)
  const [needsConnection, setNeedsConnection] = useState(false)

  useEffect(() => {
    if (!needsConnection) return
    const retry = (): void => setAttempt((count) => count + 1)
    window.addEventListener('online', retry)
    return () => window.removeEventListener('online', retry)
  }, [needsConnection])

  useEffect(() => {
    let active = true
    const cleanUps: (() => void)[] = []

    async function show(blob: Blob): Promise<void> {
      if (!active) return
      const url = URL.createObjectURL(blob)
      cleanUps.push(() => URL.revokeObjectURL(url))
      if (blob.type !== 'application/pdf') {
        setFile({ kind: 'photo', url })
        return
      }
      let viewer: typeof import('../lib/open-pdf')
      try {
        viewer = await import('../lib/open-pdf')
        await viewer.loadWorker()
      } catch (error) {
        console.error('Couldn’t load the PDF viewer', error)
        if (!active) return
        setFile({ kind: 'link', url, message: NO_VIEWER })
        setNeedsConnection(true)
        return
      }
      try {
        const pdf = await viewer.openPdf(blob)
        if (!active) {
          pdf.close()
          return
        }
        cleanUps.push(pdf.close)
        setFile({ kind: 'pdf', url, pages: pdf.pages })
      } catch (error) {
        console.error('Couldn’t show the PDF', error)
        if (active) setFile({ kind: 'link', url, message: 'This PDF can’t be shown here.' })
      }
    }

    setFile(LOADING)
    setNeedsConnection(false)
    if (waiting) {
      void show(new Blob([waiting.bytes], { type: waiting.contentType }))
    } else {
      void downloadReceiptFile(id).then((result) => {
        if (result.success) return show(result.data)
        if (!active) return
        setFile({ kind: 'unavailable', message: unavailableMessage(result.status) })
        setNeedsConnection(true)
      })
    }
    return () => {
      active = false
      cleanUps.forEach((cleanUp) => cleanUp())
    }
    // The file of a receipt never changes, so it isn't loaded again when its upload finishes.
  }, [id, attempt])

  return file
}
