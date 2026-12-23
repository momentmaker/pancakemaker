import type { ReactNode } from 'react'
import { useReceiptCapture } from '../hooks/useReceiptCapture'
import { ReceiptIcon } from './ReceiptIcon'

interface AddReceiptButtonProps {
  iconOnly?: boolean
  onChosen?: () => void
}

export function AddReceiptButton({ iconOnly, onChosen }: AddReceiptButtonProps): ReactNode {
  const capture = useReceiptCapture()
  if (!capture) return null
  return (
    <button
      type="button"
      aria-label="Add receipt"
      title="Add receipt"
      // Not `disabled`: a closing dialog must be able to give focus back to this button.
      aria-disabled={capture.progress !== ''}
      onClick={() => capture.addReceipt(onChosen)}
      className={`inline-flex min-h-11 shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-md px-3 text-sm text-text-secondary transition-colors hover:text-neon-cyan aria-disabled:opacity-50 ${
        iconOnly ? '' : 'border border-border-dim'
      }`}
    >
      <ReceiptIcon />
      {!iconOnly && 'Add receipt'}
    </button>
  )
}
