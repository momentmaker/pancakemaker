import type { ReactNode } from 'react'
import { RECEIPT_ACCEPT } from '../lib/receipt-image'
import { ReceiptIcon } from './ReceiptIcon'

interface ReceiptFileButtonProps {
  label: string
  onFiles: (files: File[]) => void
  multiple?: boolean
  disabled?: boolean
  iconOnly?: boolean
}

export function ReceiptFileButton({
  label,
  onFiles,
  multiple,
  disabled,
  iconOnly,
}: ReceiptFileButtonProps): ReactNode {
  return (
    <label
      title={label}
      className={`inline-flex min-h-11 cursor-pointer items-center gap-2 rounded-md px-3 text-sm text-text-secondary transition-colors focus-within:outline focus-within:outline-neon-cyan hover:text-neon-cyan ${
        iconOnly ? '' : 'border border-border-dim'
      } ${disabled ? 'pointer-events-none opacity-50' : ''}`}
    >
      <ReceiptIcon />
      {!iconOnly && label}
      <input
        type="file"
        aria-label={label}
        accept={RECEIPT_ACCEPT}
        multiple={multiple}
        disabled={disabled}
        className="sr-only"
        onChange={(event) => {
          const files = [...(event.target.files ?? [])]
          event.target.value = ''
          if (files.length > 0) onFiles(files)
        }}
      />
    </label>
  )
}
