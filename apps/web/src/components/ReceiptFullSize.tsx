import { useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import { ToastHostContext } from '../hooks/useUndo'
import type { AmountMark } from '../lib/find-amount'
import { Modal } from './Modal'
import { ReceiptPages, type ShownReceipt } from './ReceiptPages'

interface ReceiptFullSizeProps {
  file: ShownReceipt
  title: string
  mark: AmountMark | null
  onClose: () => void
}

/** A point of the receipt, as fractions of its width and height. */
interface Point {
  x: number
  y: number
}

export function ReceiptFullSize({ file, title, mark, onClose }: ReceiptFullSizeProps): ReactNode {
  const frame = useRef<HTMLDivElement>(null)
  const pages = useRef<HTMLButtonElement>(null)
  const [center, setCenter] = useState<Point | null>(null)
  const isLarge = center !== null

  useLayoutEffect(() => {
    if (!center || !frame.current || !pages.current) return
    const { clientWidth, clientHeight } = frame.current
    const { offsetWidth, offsetHeight } = pages.current
    frame.current.scrollTo(
      center.x * offsetWidth - clientWidth / 2,
      center.y * offsetHeight - clientHeight / 2,
    )
  }, [center])

  function toggleZoom({ currentTarget, clientX, clientY, detail }: MouseEvent): void {
    if (isLarge) {
      setCenter(null)
      return
    }
    const { left, top, width, height } = currentTarget.getBoundingClientRect()
    const isFromKeyboard = detail === 0
    setCenter(
      isFromKeyboard
        ? { x: 0.5, y: 0 }
        : { x: (clientX - left) / width, y: (clientY - top) / height },
    )
  }

  return (
    // This closes before the dialog under it, which has to keep hosting the toast.
    <ToastHostContext.Provider value={null}>
      <Modal
        open
        size="full"
        title={title}
        onClose={onClose}
        actions={
          <a
            href={file.url}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-11 items-center px-2 text-sm text-neon-cyan hover:underline"
          >
            Open in new tab
          </a>
        }
      >
        <div ref={frame} className="h-full overflow-auto p-3 sm:p-6">
          <button
            ref={pages}
            type="button"
            aria-label={isLarge ? 'Fit to screen' : 'Zoom in'}
            onClick={toggleZoom}
            className={`mx-auto block ${
              isLarge ? 'w-[min(200%,96rem)] cursor-zoom-out' : 'w-[min(100%,48rem)] cursor-zoom-in'
            }`}
          >
            <ReceiptPages file={file} alt={title} mark={mark} zoom={isLarge ? 2 : 1} />
          </button>
        </div>
      </Modal>
    </ToastHostContext.Provider>
  )
}
