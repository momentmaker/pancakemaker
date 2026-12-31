import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { useAmountMark } from '../hooks/useAmountMark'
import { useReceiptFile } from '../hooks/useReceiptFile'
import type { WaitingReceipt } from '../sync/waiting-receipts'
import { ReceiptFullSize } from './ReceiptFullSize'
import { ReceiptPages } from './ReceiptPages'

interface ReceiptViewerProps {
  id: string
  waiting?: WaitingReceipt
  alt: string
  /** In cents. It's marked where the receipt says it. */
  amount: number | null
  heightClass?: string
}

function scrollToMark(frame: HTMLElement, mark: HTMLElement): void {
  const visible = frame.getBoundingClientRect()
  const { top, bottom } = mark.getBoundingClientRect()
  if (top >= visible.top && bottom <= visible.bottom) return
  frame.scrollTop += top - visible.top - frame.clientHeight / 2
}

function PdfNote({ message, url }: { message: string; url: string }): ReactNode {
  return (
    <p className="text-xs text-text-secondary">
      {message}{' '}
      <a
        href={url}
        target="_blank"
        rel="noopener noreferrer"
        className="text-neon-cyan hover:underline"
      >
        Open PDF
      </a>
    </p>
  )
}

export function ReceiptViewer({
  id,
  waiting,
  alt,
  amount,
  heightClass = 'max-h-72',
}: ReceiptViewerProps): ReactNode {
  const file = useReceiptFile(id, waiting)
  const mark = useAmountMark(file.kind === 'pdf' ? file.pages : null, amount)
  const frameRef = useRef<HTMLDivElement>(null)
  const markRef = useRef<HTMLSpanElement>(null)
  const [isFullSize, setIsFullSize] = useState(false)

  useLayoutEffect(() => {
    if (mark && frameRef.current && markRef.current) scrollToMark(frameRef.current, markRef.current)
  }, [mark])

  if (file.kind === 'loading') {
    return (
      <p
        role="status"
        className="flex h-40 items-center justify-center rounded-md bg-bg-primary/60 text-xs text-text-secondary"
      >
        Loading receipt…
      </p>
    )
  }
  if (file.kind === 'unavailable') {
    return <p className="text-xs text-text-muted">{file.message}</p>
  }
  if (file.kind === 'link') return <PdfNote message={file.message} url={file.url} />
  return (
    <>
      <div
        ref={frameRef}
        className={`overflow-y-auto rounded-md border border-border-dim transition-colors hover:border-neon-cyan ${heightClass}`}
      >
        <button
          type="button"
          aria-label={`${alt}, full size`}
          title="Full size"
          onClick={() => setIsFullSize(true)}
          className="block w-full cursor-zoom-in"
        >
          <ReceiptPages file={file} alt={alt} mark={mark} markRef={markRef} />
        </button>
      </div>
      {file.kind === 'pdf' && file.isIncomplete && (
        <PdfNote message="Part of this PDF couldn’t be shown." url={file.url} />
      )}
      {isFullSize && (
        <ReceiptFullSize file={file} title={alt} mark={mark} onClose={() => setIsFullSize(false)} />
      )}
    </>
  )
}
