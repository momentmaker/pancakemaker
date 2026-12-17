import { useNavigate } from 'react-router-dom'
import { Card } from './Card'
import { Button } from './Button'
import { SyncIndicator } from './SyncIndicator'
import { AddDevicePanel } from './AddDevicePanel'
import { useSync } from '../sync/SyncContext'
import { getStoredToken, getStoredUserEmail, clearToken, clearUserEmail } from '../sync/api-client'

function handleSignOut(): void {
  clearToken()
  clearUserEmail()
  window.location.reload()
}

export function CloudSyncCard() {
  const { status: syncStatus, forceSync } = useSync()
  const navigate = useNavigate()
  const userEmail = getStoredUserEmail()
  const signedOut = userEmail !== null && getStoredToken() === null

  return (
    <Card className="mt-4">
      <div className="flex items-center justify-between">
        <h2 className="font-mono text-sm font-semibold text-text-secondary">Cloud Sync</h2>
        <SyncIndicator status={syncStatus} interactive={false} />
      </div>

      {signedOut ? (
        <div className="mt-2">
          <p className="text-xs text-text-muted">
            This device was signed out of <span className="text-text-primary">{userEmail}</span>
          </p>
          <p className="mt-1 text-xs text-text-muted">
            Sign in again to keep syncing. Changes you make here stay on this device until then.
          </p>
          <div className="mt-3 flex gap-2">
            <Button variant="secondary" onClick={() => navigate('/auth/login')}>
              Sign in again
            </Button>
            <Button
              variant="ghost"
              onClick={handleSignOut}
              className="text-red-400 hover:text-red-300"
            >
              Turn off sync
            </Button>
          </div>
        </div>
      ) : userEmail ? (
        <div className="mt-2">
          <p className="text-xs text-text-muted">
            Signed in as <span className="text-text-primary">{userEmail}</span>
          </p>
          <div className="mt-2 flex items-center justify-between">
            <p className="text-xs text-text-muted">
              {syncStatus === 'offline'
                ? 'No network connection.'
                : syncStatus === 'error'
                  ? 'Sync failed. Tap retry to try again.'
                  : syncStatus === 'pending'
                    ? 'Syncing changes...'
                    : 'All changes synced.'}
            </p>
            <div className="flex gap-2">
              <Button variant="ghost" onClick={forceSync} disabled={syncStatus === 'offline'}>
                {syncStatus === 'error' ? 'Retry' : 'Sync now'}
              </Button>
              <Button
                variant="ghost"
                onClick={handleSignOut}
                className="text-red-400 hover:text-red-300"
              >
                Sign out
              </Button>
            </div>
          </div>
          <div className="mt-3">
            <AddDevicePanel onSignInRejected={() => void forceSync()} />
          </div>
        </div>
      ) : (
        <div className="mt-2">
          <p className="text-xs text-text-muted">
            Sync your data across devices. Your data stays on this device until you sign in.
          </p>
          <div className="mt-3">
            <Button variant="secondary" onClick={() => navigate('/auth/login')}>
              Sign in with email
            </Button>
          </div>
        </div>
      )}
    </Card>
  )
}
