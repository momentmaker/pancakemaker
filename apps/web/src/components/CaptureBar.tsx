import { useEffect, useRef, useState } from 'react'
import { MAX_TEXT_LENGTH } from '../lib/text-limit'
import { AddReceiptButton } from './AddReceiptButton'

export interface UsualChip {
  key: string
  label: string
  detail: string
}

interface CaptureBarProps {
  open: boolean
  routeLabel: string
  onSubmit: (input: string) => void | Promise<void>
  onClose: () => void
  usuals?: UsualChip[]
  onPickUsual?: (key: string) => void
  onMore?: (input: string) => void
  describeDestination?: (input: string) => string
}

export function CaptureBar({
  open,
  routeLabel,
  onSubmit,
  onClose,
  usuals = [],
  onPickUsual,
  onMore,
  describeDestination,
}: CaptureBarProps) {
  const [value, setValue] = useState('')
  const [keyboardOffset, setKeyboardOffset] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (open) {
      setValue('')
      inputRef.current?.focus()
    }
  }, [open])

  useEffect(() => {
    const viewport = window.visualViewport
    if (!open || !viewport) return
    const update = () =>
      setKeyboardOffset(Math.max(0, window.innerHeight - viewport.height - viewport.offsetTop))
    update()
    viewport.addEventListener('resize', update)
    viewport.addEventListener('scroll', update)
    return () => {
      viewport.removeEventListener('resize', update)
      viewport.removeEventListener('scroll', update)
    }
  }, [open])

  if (!open) return null

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    await onSubmit(value)
  }

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault()
      onClose()
    }
  }

  return (
    <div
      data-kbd-popover-open
      style={{ bottom: keyboardOffset }}
      className="fixed inset-x-0 z-[55] border-t border-border-dim bg-bg-secondary px-4 pt-2 pb-[max(0.75rem,env(safe-area-inset-bottom))] shadow-lg"
    >
      <div className="mx-auto max-w-2xl">
        {usuals.length > 0 && onPickUsual && (
          <div className="mb-2 flex gap-2 overflow-x-auto pb-1" aria-label="Your usuals">
            {usuals.map((u) => (
              <button
                key={u.key}
                type="button"
                onClick={() => onPickUsual(u.key)}
                className="shrink-0 rounded-full border border-border-dim bg-bg-card px-3 py-1 text-left transition-colors hover:border-neon-cyan/50"
              >
                <span className="text-xs text-text-primary">{u.label}</span>
                <span className="ml-1.5 font-mono text-[10px] text-text-muted">{u.detail}</span>
              </button>
            ))}
          </div>
        )}
        <div className="flex min-h-10 items-center justify-between gap-3">
          <p className="min-w-0 text-xs text-text-secondary" id="capture-destination">
            {describeDestination?.(value) ?? `${routeLabel} · Today`}
          </p>
          <div className="flex">
            <AddReceiptButton iconOnly onChosen={onClose} />
            <button
              type="button"
              onClick={onClose}
              aria-label="Close capture"
              className="grid size-10 shrink-0 place-items-center rounded-md text-text-secondary hover:bg-bg-elevated hover:text-text-primary"
            >
              ✕
            </button>
          </div>
        </div>
        <form onSubmit={handleSubmit} className="flex flex-wrap items-center gap-2">
          <span className="font-mono text-base font-semibold text-neon-cyan">:</span>
          <input
            ref={inputRef}
            value={value}
            maxLength={MAX_TEXT_LENGTH}
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={handleKeyDown}
            placeholder={`Add to ${routeLabel} — e.g. 12.50 coffee #meals`}
            aria-label={`Quick capture to ${routeLabel}`}
            aria-describedby="capture-destination"
            enterKeyHint="done"
            className="min-h-11 min-w-0 flex-1 rounded-md bg-bg-primary px-2 font-mono text-base text-text-primary placeholder:text-text-muted focus:outline-neon-cyan"
          />
          <button
            type="submit"
            disabled={!value.trim()}
            className="min-h-11 shrink-0 rounded-md bg-neon-cyan px-3 font-mono text-sm font-semibold text-bg-primary disabled:opacity-40"
          >
            Save
          </button>
          {onMore && (
            <button
              type="button"
              onClick={() => onMore(value)}
              className="min-h-11 shrink-0 rounded-md px-2 font-mono text-xs text-text-secondary transition-colors hover:text-neon-cyan"
            >
              More…
            </button>
          )}
        </form>
      </div>
    </div>
  )
}
