import type { ReactNode } from 'react'
import { useReceiptCapture } from '../hooks/useReceiptCapture'
import { ReceiptIcon } from './ReceiptIcon'

interface AddReceiptButtonProps {
  iconOnly?: boolean
  onStart?: () => void
}

export function AddReceiptButton({ iconOnly, onStart }: AddReceiptButtonProps): ReactNode {
  const capture = useReceiptCapture()
  if (!capture) return null
  return (
    <button
      type="button"
      aria-label="Add receipt"
      title="Add receipt"
      disabled={capture.progress !== ''}
      onClick={() => {
        capture.addReceipt()
        onStart?.()
      }}
      className={`inline-flex min-h-11 items-center justify-center gap-2 rounded-md px-3 text-sm text-text-secondary transition-colors hover:text-neon-cyan disabled:opacity-50 ${
        iconOnly ? '' : 'border border-border-dim'
      }`}
    >
      <ReceiptIcon />
      {!iconOnly && 'Add receipt'}
    </button>
  )
}
