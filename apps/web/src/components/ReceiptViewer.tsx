import { useEffect, useState, type ReactNode } from 'react'
import { getStoredToken } from '../sync/api-client'
import { downloadReceiptFile } from '../sync/receipt-api'
import type { WaitingReceipt } from '../sync/waiting-receipts'

interface ReceiptViewerProps {
  id: string
  waiting?: WaitingReceipt
  alt: string
}

type View = { url: string; isPdf: boolean } | { message: string } | null

function unavailableMessage(status: number | undefined): string {
  if (status === 404) return 'File not on this account'
  if (!getStoredToken()) return 'Sign in to see this receipt'
  return 'Connect to the internet to see this receipt'
}

export function ReceiptViewer({ id, waiting, alt }: ReceiptViewerProps): ReactNode {
  const [view, setView] = useState<View>(null)

  useEffect(() => {
    let active = true
    let url: string | null = null
    const show = (blob: Blob): void => {
      if (!active) return
      url = URL.createObjectURL(blob)
      setView({ url, isPdf: blob.type === 'application/pdf' })
    }
    setView(null)
    if (waiting) {
      show(new Blob([waiting.bytes], { type: waiting.contentType }))
    } else {
      void downloadReceiptFile(id).then((result) => {
        if (result.success) show(result.data)
        else if (active) setView({ message: unavailableMessage(result.status) })
      })
    }
    return () => {
      active = false
      if (url) URL.revokeObjectURL(url)
    }
  }, [id, waiting])

  if (!view) return <p className="text-xs text-text-muted">Loading receipt…</p>
  if ('message' in view) return <p className="text-xs text-text-muted">{view.message}</p>
  return (
    <a
      href={view.url}
      target="_blank"
      rel="noopener noreferrer"
      className="block text-xs text-neon-cyan hover:underline"
    >
      {view.isPdf ? (
        'Open PDF'
      ) : (
        <img src={view.url} alt={alt} className="max-h-72 w-full rounded-md object-contain" />
      )}
    </a>
  )
}
