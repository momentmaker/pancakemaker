import { useState, type ReactNode } from 'react'
import { useAppState } from '../hooks/useAppState'
import { useReceipts } from '../hooks/useReceipts'
import { getScanChoice, setScanChoice } from '../lib/receipt-consent'
import { Card } from './Card'
import { Toggle } from './Toggle'

const megabytes = (bytes: number): string => Math.round(bytes / 1024 / 1024).toLocaleString('en-US')

export function ReceiptSettingsCard(): ReactNode {
  const { userId } = useAppState()
  const config = useReceipts()?.config
  const [scanning, setScanning] = useState(() => getScanChoice(userId) === 'on')
  if (!config) return null
  const { limits, usage } = config
  return (
    <Card className="mt-4">
      <h2 className="font-mono text-sm font-semibold text-text-secondary">Receipts</h2>
      <p className="mt-2 text-xs text-text-muted">
        {megabytes(usage.storageBytes)} of {megabytes(limits.storageBytes)} MB used
      </p>
      {config.scanning && (
        <div className="mt-3 space-y-2">
          <Toggle
            label="Read receipts automatically"
            checked={scanning}
            onChange={(next) => {
              setScanChoice(userId, next ? 'on' : 'off')
              setScanning(next)
            }}
          />
          <p className="text-xs text-text-muted">
            Sends receipt images from this device to Anthropic to be read. {usage.scansThisMonth} of{' '}
            {limits.scansPerMonth} scans used this month.
          </p>
        </div>
      )}
    </Card>
  )
}
