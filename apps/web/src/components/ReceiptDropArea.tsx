import type { ReactNode } from 'react'
import { useFileDrop } from '../hooks/useFileDrop'
import { ReceiptFileButton } from './ReceiptFileButton'

export function ReceiptDropArea({ onFiles }: { onFiles: (files: File[]) => void }): ReactNode {
  const { isOver, hadFolder } = useFileDrop(onFiles)
  return (
    <div
      className={`mt-4 rounded-lg border border-dashed px-4 py-6 text-center transition-colors ${
        isOver ? 'border-neon-cyan bg-bg-card' : 'border-border-dim'
      }`}
    >
      <ReceiptFileButton label="Choose files" multiple onFiles={onFiles} />
      <p className="mt-2 hidden text-sm text-text-secondary pointer-fine:block">
        or drop them anywhere on this page
      </p>
      {hadFolder && (
        <p role="alert" className="mt-2 text-sm text-neon-amber">
          A folder can’t be added. Open the folder and drop the files in it.
        </p>
      )}
    </div>
  )
}
