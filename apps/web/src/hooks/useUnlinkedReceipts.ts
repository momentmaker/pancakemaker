import { useEffect, useState } from 'react'
import { useDatabase } from '../db/DatabaseContext'
import { getUnlinkedReceipts, type ReceiptRow } from '@pancakemaker/ledger/receipts'
import { useSync } from '../sync/SyncContext'
import type { WaitingReceipt } from '../sync/waiting-receipts'

// One shared empty list, so that finding nothing doesn't render the caller again.
const NONE: ReceiptRow[] = []

export function useUnlinkedReceipts(): ReceiptRow[] {
  const db = useDatabase()
  const { receipts: receiptsVersion, expenses: expensesVersion } = useSync().tableVersions
  const [rows, setRows] = useState(NONE)
  useEffect(() => {
    let active = true
    getUnlinkedReceipts(db)
      .then((next) => {
        if (active) setRows(next.length > 0 ? next : NONE)
      })
      .catch((error: unknown) => console.error('Couldn’t load receipts', error))
    return () => {
      active = false
    }
  }, [db, receiptsVersion, expensesVersion])
  return rows
}

// A file can outlast its new row if the app closed mid-upload.
export function withoutStored(waiting: WaitingReceipt[], rows: ReceiptRow[]): WaitingReceipt[] {
  return waiting.filter((file) => !rows.some((row) => row.id === file.id))
}
