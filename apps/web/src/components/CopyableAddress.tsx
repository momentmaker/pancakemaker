import { useEffect, useState, type ReactNode } from 'react'
import { Button } from './Button'

const COPIED_MS = 2000

export function CopyableAddress({ address }: { address: string }): ReactNode {
  // An object, so that copying again is a new result and starts the time again.
  const [result, setResult] = useState<{ status: 'idle' | 'copied' | 'failed' }>({ status: 'idle' })

  useEffect(() => {
    if (result.status !== 'copied') return
    const timer = setTimeout(() => setResult({ status: 'idle' }), COPIED_MS)
    return () => clearTimeout(timer)
  }, [result])

  async function copy(): Promise<void> {
    try {
      await navigator.clipboard.writeText(address)
      setResult({ status: 'copied' })
    } catch {
      setResult({ status: 'failed' })
    }
  }

  return (
    <div className="mt-2">
      <div className="flex items-center gap-2">
        <code className="min-w-0 flex-1 select-all break-all rounded-md bg-bg-primary px-3 py-2 font-mono text-xs text-text-primary">
          {address}
        </code>
        <Button variant="secondary" className="min-h-11 shrink-0" onClick={() => void copy()}>
          {result.status === 'copied' ? 'Copied' : 'Copy'}
        </Button>
      </div>
      <span role="status" className="sr-only">
        {result.status === 'copied' ? 'Copied' : ''}
      </span>
      {result.status === 'failed' && (
        <p role="alert" className="mt-1 text-xs text-red-400">
          Couldn’t copy. Select the address instead.
        </p>
      )}
    </div>
  )
}
