import type { ReactNode } from 'react'
import { SignInCodePanel } from './SignInCodePanel'

export function AddDevicePanel({ onSignInRejected }: { onSignInRejected: () => void }): ReactNode {
  return (
    <SignInCodePanel buttonLabel="Add a device" onSignInRejected={onSignInRejected}>
      {(email) => (
        <>
          On the new device, choose Sign in, then “I have a code from another device”. Use{' '}
          <span className="text-text-primary">{email}</span> and this code.
        </>
      )}
    </SignInCodePanel>
  )
}
