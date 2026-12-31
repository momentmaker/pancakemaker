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
  /** A PDF that this app can't draw, such as one with a password. */
  | { kind: 'link'; url: string }

const LOADING: ReceiptFile = { kind: 'loading' }

function unavailableMessage(status: number | undefined): string {
  if (status === 404) return 'File not on this account'
  if (!getStoredToken()) return 'Sign in to see this receipt'
  return 'Connect to the internet to see this receipt'
}

export function useReceiptFile(id: string, waiting: WaitingReceipt | undefined): ReceiptFile {
  const [file, setFile] = useState<ReceiptFile>(LOADING)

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
      try {
        const { openPdf } = await import('../lib/open-pdf')
        const pdf = await openPdf(blob)
        if (!active) {
          pdf.close()
          return
        }
        cleanUps.push(pdf.close)
        setFile({ kind: 'pdf', url, pages: pdf.pages })
      } catch (error) {
        console.error('Couldn’t show the PDF', error)
        if (active) setFile({ kind: 'link', url })
      }
    }

    setFile(LOADING)
    if (waiting) {
      void show(new Blob([waiting.bytes], { type: waiting.contentType }))
    } else {
      void downloadReceiptFile(id).then((result) => {
        if (result.success) return show(result.data)
        if (active) setFile({ kind: 'unavailable', message: unavailableMessage(result.status) })
      })
    }
    return () => {
      active = false
      cleanUps.forEach((cleanUp) => cleanUp())
    }
    // The file of a receipt never changes, so it isn't loaded again when its upload finishes.
  }, [id])

  return file
}
