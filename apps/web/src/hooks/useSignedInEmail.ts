import { useLayoutEffect, useReducer, useRef } from 'react'
import { focusHeadingIfLost } from '../lib/focus'
import { getStoredToken, getStoredUserEmail } from '../sync/api-client'
import { useSync } from '../sync/SyncContext'

interface SignedInEmail {
  /** Null while signed out. */
  email: string | null
  /** For when a request finds that another account is signed in by now. */
  checkAgain: () => void
}

export function useSignedInEmail(): SignedInEmail {
  // Signing in and out changes the sync status, which renders this again.
  useSync()
  const [, checkAgain] = useReducer((count: number) => count + 1, 0)
  const email = getStoredToken() === null ? null : getStoredUserEmail()
  const wasSignedIn = useRef(false)

  useLayoutEffect(() => {
    if (wasSignedIn.current && !email) focusHeadingIfLost()
    wasSignedIn.current = email !== null
  }, [email])

  return { email, checkAgain }
}
