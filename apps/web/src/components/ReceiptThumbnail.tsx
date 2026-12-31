import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useIsNear } from '../hooks/useIsNear'
import { useRetryOnline } from '../hooks/useRetryOnline'
import type { InTurn } from '../hooks/useTurns'
import { loadPdfViewer } from '../lib/load-pdf-viewer'
import { readReceiptFile } from '../sync/read-receipt-file'
import type { WaitingReceipt } from '../sync/waiting-receipts'
import { ReceiptIcon } from './ReceiptIcon'

const WIDTH = 96

type Picture = { kind: 'photo'; url: string } | { kind: 'pdf' } | { kind: 'missing' }

interface ReceiptThumbnailProps {
  id: string
  waiting?: WaitingReceipt
  /** Shared by a list, because every open PDF takes a lot of a phone's memory. */
  inTurn: InTurn
}

export function ReceiptThumbnail({ id, waiting, inTurn }: ReceiptThumbnailProps): ReactNode {
  const frame = useRef<HTMLSpanElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const isNear = useIsNear(frame)
  const [wasNear, setWasNear] = useState(isNear)
  if (isNear && !wasNear) setWasNear(true)
  const [picture, setPicture] = useState<Picture | null>(null)
  const attempt = useRetryOnline(picture?.kind === 'missing')

  useEffect(() => {
    if (!wasNear) return
    let active = true
    let url: string | null = null

    async function drawFirstPage(file: Blob): Promise<void> {
      if (!active) return
      const { openPdf } = await loadPdfViewer()
      let isIncomplete = false
      const pdf = await openPdf(file, () => (isIncomplete = true))
      try {
        if (!active || !canvas.current) return
        await pdf.pages[0]?.draw(canvas.current, WIDTH * window.devicePixelRatio).done
        if (active) setPicture({ kind: isIncomplete ? 'missing' : 'pdf' })
      } finally {
        pdf.close()
      }
    }

    async function load(): Promise<void> {
      const file = await readReceiptFile(id, waiting)
      if (!active) return
      if (!file.success) {
        setPicture({ kind: 'missing' })
      } else if (file.data.type === 'application/pdf') {
        await inTurn(() => drawFirstPage(file.data))
      } else {
        url = URL.createObjectURL(file.data)
        setPicture({ kind: 'photo', url })
      }
    }

    load().catch((error: unknown) => {
      console.error('Couldn’t show a small picture of the receipt', error)
      if (active) setPicture({ kind: 'missing' })
    })
    return () => {
      active = false
      if (url) URL.revokeObjectURL(url)
    }
    // The file of a receipt never changes, so it isn't loaded again when its upload finishes.
  }, [id, wasNear, attempt, inTurn])

  return (
    <span
      ref={frame}
      className="relative flex h-28 w-24 items-center justify-center overflow-hidden rounded-md border border-border-dim bg-bg-primary text-text-muted"
    >
      <ReceiptIcon />
      <span className="absolute inset-0">
        {picture?.kind === 'photo' ? (
          <img
            data-testid="receipt-picture"
            src={picture.url}
            alt=""
            decoding="async"
            className="size-full object-cover object-top"
          />
        ) : (
          <canvas
            ref={canvas}
            data-testid="receipt-picture"
            hidden={picture?.kind !== 'pdf'}
            className="w-full"
          />
        )}
      </span>
    </span>
  )
}
