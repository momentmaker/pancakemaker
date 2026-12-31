import type { ReactNode, Ref } from 'react'
import type { ReceiptFile } from '../hooks/useReceiptFile'
import type { AmountMark } from '../lib/find-amount'
import { PdfPageView } from './PdfPageView'

export type ShownReceipt = Extract<ReceiptFile, { kind: 'photo' | 'pdf' }>

interface ReceiptPagesProps {
  file: ShownReceipt
  alt: string
  mark: AmountMark | null
  markRef?: Ref<HTMLSpanElement>
  zoom?: number
}

export function ReceiptPages({ file, alt, mark, markRef, zoom = 1 }: ReceiptPagesProps): ReactNode {
  if (file.kind === 'photo') return <img src={file.url} alt={alt} className="block w-full" />
  return (
    <span className="block space-y-2">
      {file.pages.map((page, index) => (
        <PdfPageView
          key={index}
          page={page}
          zoom={zoom}
          mark={mark?.page === index ? mark.box : null}
          markRef={markRef}
        />
      ))}
    </span>
  )
}
