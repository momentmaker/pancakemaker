import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  useCallback,
  type ReactNode,
} from 'react'
import { useDatabase } from '../db/DatabaseContext.js'
import type { Database } from '@pancakemaker/ledger/interface'
import { uploadWaitingReceipts, type UploadPass } from './receipt-upload.js'
import { generateRecurringExpenses } from '@pancakemaker/ledger/recurring-generator'
import { createSyncEngine, type SyncStatus, type SyncEngine } from './sync-engine.js'

interface SyncState {
  status: SyncStatus
  triggerSync: () => Promise<void>
  /** Resolves with the status that the sync ends in. */
  forceSync: () => Promise<SyncStatus>
  markPending: () => void
  notifyLocalChange: (tables: Iterable<string>) => void
  dataVersion: number
  tableVersions: Readonly<Record<string, number>>
}

export const SyncContext = createContext<SyncState | null>(null)

async function uploadAfterSync(db: Database): Promise<UploadPass | null> {
  const [user] = await db.query<{ id: string }>('SELECT id FROM users LIMIT 1')
  return user ? uploadWaitingReceipts(db, user.id) : null
}

export function SyncProvider({ children }: { children: ReactNode }) {
  const db = useDatabase()
  const engineRef = useRef<SyncEngine | null>(null)
  const [status, setStatus] = useState<SyncStatus>('local')
  const [dataVersion, setDataVersion] = useState(0)
  const [tableVersions, setTableVersions] = useState<Record<string, number>>({})

  // Views reload when these bump: on data from another device, and on local
  // writes made outside the view that shows them (e.g. the global capture bar).
  const bumpVersions = useCallback((tables: Iterable<string>) => {
    setDataVersion((v) => v + 1)
    setTableVersions((prev) => {
      const next = { ...prev }
      for (const t of tables) next[t] = (next[t] ?? 0) + 1
      return next
    })
  }, [])

  useEffect(() => {
    const engine = createSyncEngine(db)
    engineRef.current = engine

    setStatus(engine.getStatus())
    const unsubStatus = engine.onStatusChange(setStatus)
    const unsubData = engine.onDataReceived(bumpVersions)
    const unsubSynced = engine.onSynced(() => {
      uploadAfterSync(db)
        .then((pass) => {
          if (!pass) return
          const rowsAdded = pass.uploaded.length > 0 || pass.createdDeleted
          if (!rowsAdded && !pass.refused) return
          bumpVersions(['receipts'])
          if (rowsAdded) return engine.sync()
        })
        .catch((error: unknown) => console.error('[sync] receipt upload failed', error))
    })
    const unsubAttempted = engine.onAttempted(() => {
      generateRecurringExpenses(db)
        .then((generated) => {
          if (generated === 0) return
          bumpVersions(['expenses'])
          if (engine.getStatus() === 'synced') return engine.sync()
        })
        .catch((error: unknown) => console.error('[sync] recurring charges failed', error))
    })
    engine.start()

    return () => {
      unsubStatus()
      unsubData()
      unsubSynced()
      unsubAttempted()
      engine.stop()
      engineRef.current = null
    }
  }, [db, bumpVersions])

  const triggerSync = useCallback(async () => {
    await engineRef.current?.sync()
  }, [])

  const forceSync = useCallback(async () => {
    const engine = engineRef.current
    await engine?.sync(true)
    return engine?.getStatus() ?? 'local'
  }, [])

  const markPending = useCallback(() => {
    if (status === 'synced') setStatus('pending')
  }, [status])

  return (
    <SyncContext.Provider
      value={{
        status,
        triggerSync,
        forceSync,
        markPending,
        notifyLocalChange: bumpVersions,
        dataVersion,
        tableVersions,
      }}
    >
      {children}
    </SyncContext.Provider>
  )
}

export function useSync(): SyncState {
  const ctx = useContext(SyncContext)
  if (!ctx) throw new Error('useSync must be used inside <SyncProvider>')
  return ctx
}
