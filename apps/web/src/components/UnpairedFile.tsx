import { useEffect, useId, useState, type ReactNode } from 'react'
import { optionText } from '../lib/expected-receipts'
import type { ExpectedReceipt } from '../sync/ai-api'
import { Button } from './Button'

const isPdf = ({ name, type }: File): boolean => type === 'application/pdf' || /\.pdf$/i.test(name)

/** Shows nothing when the browser can’t, as most can’t show a HEIC. */
function PhotoPreview({ file }: { file: File }): ReactNode {
  const [url, setUrl] = useState<string | null>(null)
  const [isLarge, setIsLarge] = useState(false)

  useEffect(() => {
    const created = URL.createObjectURL(file)
    setUrl(created)
    return () => URL.revokeObjectURL(created)
  }, [file])

  if (!url) return null
  return (
    <button
      type="button"
      aria-expanded={isLarge}
      aria-label={`Larger picture of ${file.name}`}
      onClick={() => setIsLarge(!isLarge)}
      className={`shrink-0 overflow-hidden rounded-md border border-border-dim bg-bg-primary ${
        isLarge ? 'w-full' : 'h-28 w-20'
      }`}
    >
      <img
        src={url}
        alt=""
        loading="lazy"
        decoding="async"
        onError={() => setUrl(null)}
        className={isLarge ? 'mx-auto max-h-[80vh] object-contain' : 'size-full object-cover'}
      />
    </button>
  )
}

export interface ExpenseChoice {
  receipt: ExpectedReceipt
  withReading: boolean
}

interface UnpairedFileProps {
  file: File
  problem: string | null
  choices: ExpenseChoice[]
  canLeave: boolean
  onChoose: (receipt: ExpectedReceipt) => void
  onLeave: () => void
}

export function UnpairedFile({
  file,
  problem,
  choices,
  canLeave,
  onChoose,
  onLeave,
}: UnpairedFileProps): ReactNode {
  const [picked, setPicked] = useState('')
  const nameId = useId()
  const selectId = useId()
  // Another file can have been given to the picked expense since.
  const chosen = choices.find(({ receipt }) => receipt.id === picked)?.receipt

  return (
    <li
      tabIndex={-1}
      aria-labelledby={nameId}
      className="py-4 [overflow-wrap:anywhere] focus-visible:outline-neon-cyan"
    >
      <div className="flex flex-wrap gap-3">
        {!isPdf(file) && <PhotoPreview file={file} />}
        <div className="min-w-48 flex-1">
          <p id={nameId} className="text-sm text-text-primary">
            <bdi>{file.name}</bdi>
          </p>
          {problem && <p className="mt-1 text-xs text-neon-amber">{problem}</p>}
          {choices.length > 0 && (
            <>
              <label htmlFor={selectId} className="mt-2 block text-xs text-text-secondary">
                Expense
                <span className="sr-only">
                  {' '}
                  for <bdi>{file.name}</bdi>
                </span>
              </label>
              {/* An iPhone zooms in on a field with smaller text. */}
              <select
                id={selectId}
                value={chosen?.id ?? ''}
                onChange={(event) => setPicked(event.target.value)}
                className="mt-1 min-h-11 w-full rounded-md border border-border-dim bg-bg-primary px-3 text-base text-text-primary sm:text-sm"
              >
                <option value="">Choose an expense</option>
                {choices.map(({ receipt, withReading }) => (
                  <option key={receipt.id} value={receipt.id}>
                    {optionText(receipt, withReading)}
                  </option>
                ))}
              </select>
            </>
          )}
          <div className="mt-2 flex flex-wrap gap-2">
            {choices.length > 0 && (
              <Button
                className="min-h-11"
                aria-describedby={nameId}
                disabled={!chosen}
                onClick={() => chosen && onChoose(chosen)}
              >
                Add
              </Button>
            )}
            {canLeave && (
              <Button
                variant="secondary"
                className="min-h-11"
                aria-describedby={nameId}
                onClick={onLeave}
              >
                Leave in Receipts to review
              </Button>
            )}
          </div>
        </div>
      </div>
    </li>
  )
}
