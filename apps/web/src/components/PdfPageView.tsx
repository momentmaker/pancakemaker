import { useEffect, useRef, useState, type ReactNode, type Ref, type RefObject } from 'react'
import type { Box } from '../lib/find-amount'
import type { PdfPage } from '../lib/open-pdf'

const percent = (fraction: number): string => `${fraction * 100}%`

function useIsNear(target: RefObject<Element | null>): boolean {
  const [isNear, setIsNear] = useState(typeof IntersectionObserver === 'undefined')

  useEffect(() => {
    if (!target.current || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(
      (entries) => setIsNear(entries.at(-1)!.isIntersecting),
      { rootMargin: '400px' },
    )
    observer.observe(target.current)
    return () => observer.disconnect()
  }, [target])

  return isNear
}

interface PdfPageViewProps {
  page: PdfPage
  /** Drawn again when it changes, so that a larger page is sharp too. */
  zoom: number
  mark: Box | null
  markRef?: Ref<HTMLSpanElement>
}

export function PdfPageView({ page, zoom, mark, markRef }: PdfPageViewProps): ReactNode {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const isNear = useIsNear(canvasRef)
  const [hasFailed, setHasFailed] = useState(false)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!isNear || !canvas) return
    setHasFailed(false)
    const drawing = page.draw(canvas, canvas.clientWidth * window.devicePixelRatio)
    drawing.done.catch((error: unknown) => {
      console.error('Couldn’t draw a page of the PDF', error)
      setHasFailed(true)
    })
    return () => {
      drawing.cancel()
      // iPhones cap the memory of all canvases together, and don’t free it promptly.
      canvas.width = 0
      canvas.height = 0
    }
  }, [page, isNear, zoom])

  return (
    <span
      className="relative block bg-white"
      style={{ aspectRatio: `${page.width} / ${page.height}` }}
    >
      <canvas ref={canvasRef} className="absolute inset-0 size-full" />
      {hasFailed && (
        <span className="absolute inset-x-0 top-4 text-center text-xs text-bg-primary">
          Part of this PDF couldn’t be shown
        </span>
      )}
      {mark && (
        <span
          ref={markRef}
          data-testid="amount-mark"
          className="absolute rounded-sm bg-neon-cyan/50 mix-blend-multiply outline-2 outline-offset-2 outline-neon-cyan"
          style={{
            left: percent(mark.left),
            top: percent(mark.top),
            width: percent(mark.width),
            height: percent(mark.height),
          }}
        />
      )}
    </span>
  )
}
