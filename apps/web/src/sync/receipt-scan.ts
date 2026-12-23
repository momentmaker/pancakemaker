import type { Database } from '@pancakemaker/ledger/interface'
import { getCategoriesByRoute } from '@pancakemaker/ledger/queries'
import { changeReceipt, getReceipt } from '@pancakemaker/ledger/receipts'
import type { AppState } from '../hooks/useAppState'
import { localDateString } from '@pancakemaker/ledger/month'
import { getScanChoice } from '../lib/receipt-consent'
import { categoryLabel, readScan } from '../lib/receipt-draft'
import { scanReceiptFile } from './receipt-api'

const FAILED = 'Couldn’t scan this receipt'
const running = new Map<string, Promise<string | null>>()

async function scan(db: Database, app: AppState, id: string): Promise<string | null> {
  const categories = [
    ...(await getCategoriesByRoute(db, app.personalRouteId)),
    ...(await getCategoriesByRoute(db, app.businessRouteId)),
  ]
  const result = await scanReceiptFile(
    id,
    categories.map((category) => categoryLabel(category, app.businessRouteId)),
  )
  if (!result.success) {
    if (result.code === 'too_long') {
      await changeReceipt(db, app.userId, id, { scan_status: 'failed' })
    }
    return result.code ? result.error : FAILED
  }
  if (result.data.status === 'unreadable') {
    await changeReceipt(db, app.userId, id, { scan_status: 'failed' })
    return 'Couldn’t read this one'
  }
  await changeReceipt(db, app.userId, id, readScan(result.data.scan, localDateString()))
  return null
}

// Opening a receipt from the tray while a batch is still scanning must not use two scans.
export function scanReceipt(db: Database, app: AppState, id: string): Promise<string | null> {
  const current = running.get(id) ?? scan(db, app, id).finally(() => running.delete(id))
  running.set(id, current)
  return current
}

// Skips a receipt that was already read, and one still waiting to upload, which has no row yet.
export async function scanIfChosen(
  db: Database,
  app: AppState,
  id: string,
): Promise<string | null> {
  try {
    if (getScanChoice(app.userId) !== 'on') return null
    const row = await getReceipt(db, id)
    if (row?.scan_status !== 'none' || row.deleted_at) return null
    return await scanReceipt(db, app, id)
  } catch (error) {
    console.error('Couldn’t scan the receipt', error)
    return FAILED
  }
}
