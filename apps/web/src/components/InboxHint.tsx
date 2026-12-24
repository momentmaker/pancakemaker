import type { ReactNode } from 'react'
import { getStoredUserEmail } from '../sync/api-client'
import { CopyableAddress } from './CopyableAddress'

function SignInAddress(): ReactNode {
  return <bdi>{getStoredUserEmail() ?? 'the address you sign in with'}</bdi>
}

/** For Receipts to review. */
export function InboxLine({ address }: { address: string }): ReactNode {
  return (
    <p className="text-xs text-text-muted [overflow-wrap:anywhere]">
      Or email them to{' '}
      <a href={`mailto:${address}`} className="text-neon-cyan underline">
        {address}
      </a>{' '}
      from <SignInAddress />.
    </p>
  )
}

/** For Settings. */
export function InboxSettings({ address }: { address: string }): ReactNode {
  return (
    <div className="mt-4 text-xs text-text-muted [overflow-wrap:anywhere]">
      <p>
        Email receipts from <SignInAddress /> to this address. They wait in Receipts to review.
      </p>
      <CopyableAddress address={address} />
      <p className="mt-2">
        If your address is on your own domain, the domain needs a DMARC record. Without one, your
        emails are dropped without an answer.
      </p>
    </div>
  )
}
