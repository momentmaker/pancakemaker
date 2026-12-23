import { useEffect, useState, type ReactNode } from 'react'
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

interface SignInCodePanelProps {
  buttonLabel: string
  buttonClassName?: string
  onSignInRejected: () => void
  children: (email: string) => ReactNode
}

export function SignInCodePanel({
  buttonLabel,
  buttonClassName,
  onSignInRejected,
  children,
}: SignInCodePanelProps): ReactNode {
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
      <Button variant="secondary" className={buttonClassName} onClick={() => void requestCode()}>
        {buttonLabel}
      </Button>
    )
  }

  if (state.status === 'loading') {
    return (
      <p role="status" className="text-xs text-text-muted">
        Creating a code…
      </p>
    )
  }

  if (state.status === 'error') {
    return (
      <div className="flex items-center justify-between gap-2">
        <p role="alert" className="text-xs text-red-400">
          {state.message}
        </p>
        <Button variant="ghost" className={buttonClassName} onClick={() => void requestCode()}>
          Try again
        </Button>
      </div>
    )
  }

  const remaining = secondsUntil(state.deviceCode.expiresAt, now)
  if (remaining === 0) {
    return (
      <div className="flex items-center justify-between gap-2">
        <p role="status" className="text-xs text-text-muted">
          That code expired.
        </p>
        <Button variant="secondary" className={buttonClassName} onClick={() => void requestCode()}>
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
      <p className="mt-3 text-xs text-text-secondary">{children(state.deviceCode.email)}</p>
    </div>
  )
}
