import { useEffect, useState } from 'react'
import { Button } from './Button'
import { createDeviceCode, type DeviceCode } from '../sync/api-client'

type PanelState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ready'; deviceCode: DeviceCode }
  | { status: 'error'; message: string }

function secondsUntil(iso: string, now: number): number {
  return Math.max(0, Math.ceil((new Date(iso).getTime() - now) / 1000))
}

function formatCountdown(totalSeconds: number): string {
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return `${minutes}:${String(seconds).padStart(2, '0')}`
}

export function AddDevicePanel({ onSignInRejected }: { onSignInRejected: () => void }) {
  const [state, setState] = useState<PanelState>({ status: 'idle' })
  const [now, setNow] = useState(() => Date.now())

  useEffect(() => {
    if (state.status !== 'ready') return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [state.status])

  async function requestCode(): Promise<void> {
    setState({ status: 'loading' })
    const result = await createDeviceCode()
    if (!result.success && result.status === 401) onSignInRejected()
    setNow(Date.now())
    setState(
      result.success
        ? { status: 'ready', deviceCode: result.data }
        : { status: 'error', message: result.error },
    )
  }

  if (state.status === 'idle') {
    return (
      <Button variant="secondary" onClick={() => void requestCode()}>
        Add a device
      </Button>
    )
  }

  if (state.status === 'loading') {
    return <p className="text-xs text-text-muted">Creating a code…</p>
  }

  if (state.status === 'error') {
    return (
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs text-red-400">{state.message}</p>
        <Button variant="ghost" onClick={() => void requestCode()}>
          Try again
        </Button>
      </div>
    )
  }

  const remaining = secondsUntil(state.deviceCode.expiresAt, now)
  if (remaining === 0) {
    return (
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs text-text-muted">That code expired.</p>
        <Button variant="secondary" onClick={() => void requestCode()}>
          New code
        </Button>
      </div>
    )
  }

  return (
    <div className="rounded-md border border-border-dim bg-bg-secondary p-4 text-center">
      <p className="font-mono text-3xl font-bold tracking-[0.3em] text-neon-cyan">
        {state.deviceCode.code}
      </p>
      <p className="mt-2 text-xs text-text-muted">Expires in {formatCountdown(remaining)}</p>
      <p className="mt-3 text-xs text-text-secondary">
        On the new device, choose Sign in, then “I have a code from another device”. Use{' '}
        <span className="text-text-primary">{state.deviceCode.email}</span> and this code.
      </p>
    </div>
  )
}
