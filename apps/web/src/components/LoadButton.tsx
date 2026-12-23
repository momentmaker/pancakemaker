import { useState, type ReactNode } from 'react'
import { Button } from './Button'

interface LoadButtonProps {
  children: ReactNode
  problem: string | null
  onLoad: () => Promise<void>
}

export function LoadButton({ children, problem, onLoad }: LoadButtonProps): ReactNode {
  const [busy, setBusy] = useState(false)

  async function load(): Promise<void> {
    if (busy) return
    setBusy(true)
    await onLoad()
    setBusy(false)
  }

  return (
    <div className="mt-4 flex flex-wrap items-center gap-3">
      {problem && !busy && (
        <p role="alert" className="text-sm text-red-400">
          {problem}
        </p>
      )}
      {/* A disabled button would lose focus, also when loading fails. */}
      <Button
        variant="secondary"
        className="min-h-11 aria-disabled:opacity-40"
        aria-disabled={busy}
        onClick={() => void load()}
      >
        {busy ? 'Loading…' : children}
      </Button>
    </div>
  )
}
