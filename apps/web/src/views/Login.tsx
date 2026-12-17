import { useState, useRef, type FormEvent, type KeyboardEvent, type ClipboardEvent } from 'react'
import { Link } from 'react-router-dom'
import { isValidEmail } from '@pancakemaker/shared'
import {
  requestMagicLink,
  verifyCode,
  EMAIL_NOT_CONFIGURED,
  storeToken,
  storeUserEmail,
  getStoredUserEmail,
  snapshotSignIn,
  restoreSignIn,
} from '../sync/api-client'
import { useSync } from '../sync/SyncContext'
import { useDatabase } from '../db/DatabaseContext'
import { reconcileAfterAuth, AccountSwitchBlockedError } from '../sync/reconcile'

const CODE_LENGTH = 6

type CodeSource = 'email' | 'device' | 'server-without-email'

export function Login() {
  const [email, setEmail] = useState(() => getStoredUserEmail() ?? '')
  const [loading, setLoading] = useState(false)
  const [sent, setSent] = useState(false)
  const [codeSource, setCodeSource] = useState<CodeSource>('email')
  const [error, setError] = useState<string | null>(null)
  const [digits, setDigits] = useState<string[]>(Array(CODE_LENGTH).fill(''))
  const [verifying, setVerifying] = useState(false)
  const [syncing, setSyncing] = useState(false)
  const inputRefs = useRef<(HTMLInputElement | null)[]>([])
  const db = useDatabase()
  const { forceSync } = useSync()

  async function handleSubmit(e: FormEvent): Promise<void> {
    e.preventDefault()
    setError(null)
    setLoading(true)

    const result = await requestMagicLink(email.trim())

    setLoading(false)
    if (result.success) {
      setCodeSource('email')
      setSent(true)
    } else if (result.code === EMAIL_NOT_CONFIGURED) {
      setCodeSource('server-without-email')
      setSent(true)
    } else {
      setError(result.error)
    }
  }

  function startDeviceCodeEntry(): void {
    if (!isValidEmail(email.trim())) {
      setError('Enter the email you use on your other device first.')
      return
    }
    setError(null)
    setCodeSource('device')
    setSent(true)
  }

  async function submitCode(allDigits: string[]): Promise<void> {
    const code = allDigits.join('')
    if (code.length !== CODE_LENGTH) return

    setError(null)
    setVerifying(true)

    const result = await verifyCode(email.trim(), code)

    if (!result.success) {
      setError(result.error)
      setVerifying(false)
      return
    }

    const previousSignIn = snapshotSignIn()
    storeToken(result.data.token)
    storeUserEmail(result.data.user.email)
    setVerifying(false)
    setSyncing(true)

    try {
      await reconcileAfterAuth(db, result.data.user)
      await forceSync()
    } catch (err) {
      restoreSignIn(previousSignIn)
      setError(
        err instanceof AccountSwitchBlockedError
          ? err.message
          : 'Failed to sync your data. Please sign in again.',
      )
      setSyncing(false)
      return
    }

    window.location.href = '/'
  }

  function handleDigitChange(index: number, value: string): void {
    if (!/^\d?$/.test(value)) return

    const next = [...digits]
    next[index] = value
    setDigits(next)

    if (value && index < CODE_LENGTH - 1) {
      inputRefs.current[index + 1]?.focus()
    }

    if (value && index === CODE_LENGTH - 1) {
      submitCode(next)
    }
  }

  function handleKeyDown(index: number, e: KeyboardEvent<HTMLInputElement>): void {
    if (e.key === 'Backspace' && !digits[index] && index > 0) {
      inputRefs.current[index - 1]?.focus()
    }
  }

  function handlePaste(e: ClipboardEvent<HTMLInputElement>): void {
    e.preventDefault()
    const pasted = e.clipboardData.getData('text').replace(/\D/g, '').slice(0, CODE_LENGTH)
    if (!pasted) return

    const next = [...digits]
    for (let i = 0; i < pasted.length; i++) {
      next[i] = pasted[i]
    }
    setDigits(next)

    const focusIndex = Math.min(pasted.length, CODE_LENGTH - 1)
    inputRefs.current[focusIndex]?.focus()

    if (pasted.length === CODE_LENGTH) {
      submitCode(next)
    }
  }

  function resetToEmail(): void {
    setSent(false)
    setCodeSource('email')
    setEmail('')
    setDigits(Array(CODE_LENGTH).fill(''))
    setError(null)
    setVerifying(false)
    setSyncing(false)
  }

  const isSubmitting = verifying || syncing

  return (
    <div className="flex min-h-screen items-center justify-center bg-bg-primary">
      <div className="w-full max-w-sm rounded-lg border border-border-dim bg-bg-card p-8">
        <h1 className="text-center font-mono text-2xl font-bold text-neon-cyan">pancakemaker</h1>
        <p className="mt-1 text-center text-xs text-text-muted">
          Stack your expenses. Keep your data.
        </p>

        {sent ? (
          <div className="mt-6 text-center">
            {syncing ? (
              <p className="text-sm text-text-secondary">Syncing your data...</p>
            ) : (
              <>
                {codeSource === 'email' && (
                  <>
                    <p className="text-sm text-text-primary">Enter the code from your email</p>
                    <p className="mt-1 text-xs text-text-muted">
                      We sent a code to <span className="text-text-primary">{email}</span>
                    </p>
                  </>
                )}
                {codeSource === 'device' && (
                  <>
                    <p className="text-sm text-text-primary">
                      Enter the code from your other device
                    </p>
                    <p className="mt-1 text-xs text-text-muted">
                      On a device that’s already signed in, open Settings → Add a device.
                    </p>
                  </>
                )}
                {codeSource === 'server-without-email' && (
                  <>
                    <p className="text-sm text-text-primary">Enter a sign-in code</p>
                    <p className="mt-1 text-xs text-text-muted">
                      This server doesn’t send email. On a device that’s already signed in, open
                      Settings → Add a device, then enter the code here.
                    </p>
                  </>
                )}
                {codeSource !== 'email' && (
                  <p className="mt-2 text-xs text-text-muted">
                    Signing in as <span className="text-text-primary">{email}</span>
                  </p>
                )}
                {codeSource === 'server-without-email' && (
                  <p className="mt-2 text-xs text-text-muted">
                    No signed-in device yet? Whoever set up this server can create a sign-in link
                    for you.
                  </p>
                )}

                <div className="mt-6 flex justify-center gap-2">
                  {digits.map((digit, i) => (
                    <input
                      key={i}
                      ref={(el) => {
                        inputRefs.current[i] = el
                      }}
                      type="text"
                      inputMode="numeric"
                      maxLength={1}
                      value={digit}
                      onChange={(e) => handleDigitChange(i, e.target.value)}
                      onKeyDown={(e) => handleKeyDown(i, e)}
                      onPaste={i === 0 ? handlePaste : undefined}
                      disabled={isSubmitting}
                      autoFocus={i === 0}
                      className="h-12 w-10 rounded-md border border-border-dim bg-bg-secondary text-center font-mono text-xl text-text-primary focus:border-neon-cyan focus:outline-none disabled:opacity-40"
                    />
                  ))}
                </div>

                {verifying && <p className="mt-4 text-xs text-text-muted">Verifying...</p>}
                {error && <p className="mt-4 text-xs text-red-400">{error}</p>}

                {codeSource === 'email' && (
                  <a
                    href="mailto:"
                    className="mt-4 inline-block rounded-md border border-border-dim px-4 py-2 text-sm text-text-secondary transition-colors hover:border-neon-cyan hover:text-neon-cyan"
                  >
                    Open Mail App
                  </a>
                )}

                <button
                  type="button"
                  onClick={resetToEmail}
                  disabled={isSubmitting}
                  className="mt-4 text-xs text-neon-cyan hover:underline disabled:opacity-40"
                >
                  Try a different email
                </button>
              </>
            )}
          </div>
        ) : (
          <>
            <p className="mt-2 text-center text-sm text-text-secondary">
              Enter your email for a magic link
            </p>
            <form className="mt-6" onSubmit={handleSubmit}>
              <input
                type="email"
                placeholder="you@example.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
                className="w-full rounded-md border border-border-dim bg-bg-secondary px-4 py-2.5 font-mono text-base text-text-primary placeholder:text-text-muted focus:border-neon-cyan focus:outline-none"
              />
              {error && <p className="mt-2 text-xs text-red-400">{error}</p>}
              <button
                type="submit"
                disabled={loading}
                className="mt-4 w-full rounded-md bg-neon-cyan px-4 py-2.5 text-sm font-semibold text-bg-primary transition-colors hover:bg-neon-cyan/80 disabled:opacity-40"
              >
                {loading ? 'Sending...' : 'Send Magic Link'}
              </button>
              <button
                type="button"
                onClick={startDeviceCodeEntry}
                disabled={loading}
                className="mt-3 w-full text-xs text-neon-cyan hover:underline disabled:opacity-40"
              >
                I have a code from another device
              </button>
            </form>
          </>
        )}

        <div className="mt-6 text-center">
          <Link to="/" className="text-xs text-text-muted hover:text-text-secondary">
            Continue without sign in
          </Link>
        </div>
      </div>
    </div>
  )
}
