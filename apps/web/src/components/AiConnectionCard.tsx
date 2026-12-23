import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { Card } from './Card'
import { Button } from './Button'
import { Modal } from './Modal'
import { SignInCodePanel } from './SignInCodePanel'
import { useSync } from '../sync/SyncContext'
import { getStoredToken, getStoredUserEmail, isSignedInAs } from '../sync/api-client'
import {
  AI_OFF,
  disconnectAi,
  getAiConnections,
  type AiConnection,
  type AiConnections,
} from '../sync/ai-api'

const COPIED_MS = 2000
const TOUCH_TARGET = 'min-h-11 shrink-0'

const formatDay = (iso: string): string =>
  new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })

function Address({ address }: { address: string }): ReactNode {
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
        <Button variant="secondary" className={TOUCH_TARGET} onClick={() => void copy()}>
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

interface DisconnectDialogProps {
  connection: AiConnection
  onClose: () => void
  onDisconnected: () => void
  onSignInRejected: () => void
}

function DisconnectDialog({
  connection,
  onClose,
  onDisconnected,
  onSignInRejected,
}: DisconnectDialogProps): ReactNode {
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)

  async function disconnect(): Promise<void> {
    setBusy(true)
    setFailed(false)
    const result = await disconnectAi(connection.id)
    if (result.success || result.status === 404) return onDisconnected()
    if (result.status === 401) onSignInRejected()
    setBusy(false)
    setFailed(true)
  }

  return (
    <Modal open onClose={onClose} title="Disconnect AI app" busy={busy}>
      <p className="text-sm text-text-secondary [overflow-wrap:anywhere]">
        Disconnect <bdi>{connection.client_name}</bdi>? It will stop seeing your expenses right
        away.
      </p>
      {failed && (
        <p role="alert" className="mt-3 text-sm text-red-400">
          Couldn’t disconnect. Try again.
        </p>
      )}
      <div className="mt-4 flex justify-end gap-2">
        <Button variant="ghost" className={TOUCH_TARGET} disabled={busy} onClick={onClose}>
          Cancel
        </Button>
        <Button
          variant="danger"
          className={TOUCH_TARGET}
          disabled={busy}
          onClick={() => void disconnect()}
        >
          Disconnect
        </Button>
      </div>
    </Modal>
  )
}

function ConnectionRow({
  connection,
  onDisconnect,
}: {
  connection: AiConnection
  onDisconnect: () => void
}): ReactNode {
  return (
    <li className="flex items-center justify-between gap-3 py-3">
      <div className="min-w-0 text-xs text-text-muted">
        <p className="text-sm text-text-primary [overflow-wrap:anywhere]">
          <bdi>{connection.client_name}</bdi>
        </p>
        <p className="mt-1">{connection.access === 'edit' ? 'Can read and edit' : 'Can read'}</p>
        <p>
          {connection.last_used_at
            ? `Last used ${formatDay(connection.last_used_at)}`
            : 'Not used yet'}
        </p>
        <p>Connected {formatDay(connection.created_at)}</p>
      </div>
      <Button
        variant="ghost"
        className={TOUCH_TARGET}
        aria-label={`Disconnect ${connection.client_name}`}
        onClick={onDisconnect}
      >
        Disconnect
      </Button>
    </li>
  )
}

function SignedInAiConnectionCard({ email }: { email: string }): ReactNode {
  const { forceSync } = useSync()
  const [loaded, setLoaded] = useState<AiConnections | null>(null)
  const [asking, setAsking] = useState<AiConnection | null>(null)
  const [disconnects, setDisconnects] = useState(0)
  const heading = useRef<HTMLHeadingElement>(null)
  // A list answers for the moment it was asked for, so an older one must not replace a newer one.
  const asked = useRef(0)
  const outdated = useRef(0)

  const signInRejected = useCallback(() => void forceSync(), [forceSync])

  const load = useCallback(async (): Promise<void> => {
    const request = ++asked.current
    const result = await getAiConnections()
    if (request <= outdated.current || !isSignedInAs(email)) return
    if (result.success || result.code === AI_OFF) {
      outdated.current = request
      setLoaded(result.success ? result.data : null)
    } else if (result.status === 401) {
      signInRejected()
    }
  }, [email, signInRejected])

  useEffect(() => {
    const reload = (): void => void load()
    const reloadWhenVisible = (): void => {
      if (document.visibilityState === 'visible') reload()
    }
    reload()
    document.addEventListener('visibilitychange', reloadWhenVisible)
    window.addEventListener('online', reload)
    return () => {
      document.removeEventListener('visibilitychange', reloadWhenVisible)
      window.removeEventListener('online', reload)
    }
  }, [load])

  // The button that had focus went with its row. The heading can't take focus until the dialog has gone.
  useEffect(() => {
    if (disconnects > 0) heading.current?.focus()
  }, [disconnects])

  if (!loaded) return null

  const closeDialog = (id: string): void =>
    setAsking((current) => (current?.id === id ? null : current))

  function remove(id: string): void {
    outdated.current = asked.current
    setLoaded(
      (current) =>
        current && {
          ...current,
          connections: current.connections.filter((connection) => connection.id !== id),
        },
    )
    closeDialog(id)
    setDisconnects((count) => count + 1)
  }

  return (
    <Card className="mt-4">
      <h2
        ref={heading}
        tabIndex={-1}
        className="font-mono text-sm font-semibold text-text-secondary focus-visible:outline-neon-cyan"
      >
        AI connection
      </h2>
      <p className="mt-2 text-xs text-text-muted">
        Connect your own AI app, such as Claude, to ask about your expenses, or to change them if
        you allow it. Add this address in the app:
      </p>
      <Address address={loaded.address} />
      <p className="mt-2 text-xs text-text-muted">
        A connected AI, and the company that runs it, can see the expenses and receipts it reads.
      </p>
      <div className="mt-3">
        <SignInCodePanel
          buttonLabel="Show a sign-in code"
          buttonClassName={TOUCH_TARGET}
          onSignInRejected={signInRejected}
        >
          {(codeEmail) => (
            <>
              Use <span className="text-text-primary [overflow-wrap:anywhere]">{codeEmail}</span>{' '}
              and this code on the page your AI app opens.
            </>
          )}
        </SignInCodePanel>
      </div>
      {loaded.connections.length === 0 ? (
        <p className="mt-3 border-t border-border-dim pt-3 text-xs text-text-muted">
          No AI apps connected yet.
        </p>
      ) : (
        <ul
          aria-label="Connected AI apps"
          className="mt-3 divide-y divide-border-dim border-t border-border-dim"
        >
          {loaded.connections.map((connection) => (
            <ConnectionRow
              key={connection.id}
              connection={connection}
              onDisconnect={() => setAsking(connection)}
            />
          ))}
        </ul>
      )}
      <Link
        to="/settings/ai-activity"
        className="mt-3 flex min-h-11 items-center justify-between gap-3 border-t border-border-dim pt-3 text-sm text-neon-cyan hover:underline"
      >
        AI activity <span aria-hidden="true">→</span>
      </Link>
      {asking && (
        <DisconnectDialog
          key={asking.id}
          connection={asking}
          onClose={() => closeDialog(asking.id)}
          onDisconnected={() => remove(asking.id)}
          onSignInRejected={signInRejected}
        />
      )}
    </Card>
  )
}

export function AiConnectionCard(): ReactNode {
  // Signing in and out changes the sync status, which renders this again.
  useSync()
  const email = getStoredUserEmail()
  if (!email || getStoredToken() === null) return null
  return <SignedInAiConnectionCard key={email} email={email} />
}
