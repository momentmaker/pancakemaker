import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import type { ReceiptsConfig } from '@pancakemaker/shared'
import { useDatabase } from '../db/DatabaseContext'
import { prepareReceiptFile, ReceiptFileError } from '../lib/receipt-image'
import { getStoredToken } from '../sync/api-client'
import { getReceiptsConfig } from '../sync/receipt-api'
import { discardReceipt, restoreReceipt, uploadWaitingReceipts } from '../sync/receipt-upload'
import { useSync } from '../sync/SyncContext'
import { waitingReceipts, type WaitingReceipt } from '../sync/waiting-receipts'
import { useAppState } from './useAppState'
import { useUndo } from './useUndo'

export type StoredFile = { id: string } | { problem: string }

export interface ReceiptsContextValue {
  signedIn: boolean
  config: ReceiptsConfig | null
  waiting: WaitingReceipt[]
  storeFile: (file: File, expenseKey: string | null) => Promise<StoredFile>
  removeReceipt: (id: string) => Promise<void>
  retryUploads: () => Promise<void>
}

export const ReceiptsContext = createContext<ReceiptsContextValue | null>(null)

const configKey = (userId: string): string => `pancakemaker_receipts_config:${userId}`

function savedConfig(userId: string): ReceiptsConfig | null {
  try {
    return JSON.parse(localStorage.getItem(configKey(userId)) ?? 'null') as ReceiptsConfig | null
  } catch {
    return null
  }
}

export function ReceiptsProvider({ children }: { children: ReactNode }): ReactNode {
  const db = useDatabase()
  const { userId } = useAppState()
  const { status, tableVersions, notifyLocalChange, triggerSync } = useSync()
  const offerUndo = useUndo()?.offerUndo
  const receiptVersion = tableVersions['receipts'] ?? 0
  const [config, setConfig] = useState<ReceiptsConfig | null>(() => savedConfig(userId))
  const [waiting, setWaiting] = useState<WaitingReceipt[]>([])
  const removing = useRef(new Set<string>())
  const signedIn = getStoredToken() !== null
  const offline = status === 'offline'

  useEffect(() => {
    if (!signedIn) return
    let active = true
    void getReceiptsConfig().then((result) => {
      if (!active) return
      if (!result.success && result.status !== 404) return
      const next = result.success ? result.data : null
      setConfig(next)
      localStorage.setItem(configKey(userId), JSON.stringify(next))
    })
    return () => {
      active = false
    }
  }, [signedIn, userId, offline, receiptVersion])

  const reloadWaiting = useCallback(async () => {
    setWaiting(await waitingReceipts.list(userId))
  }, [userId])

  useEffect(() => {
    reloadWaiting().catch((error: unknown) => console.error('Couldn’t list receipts', error))
  }, [reloadWaiting, receiptVersion])

  const refresh = useCallback(async () => {
    await reloadWaiting()
    notifyLocalChange(['receipts'])
    void triggerSync()
  }, [reloadWaiting, notifyLocalChange, triggerSync])

  const storeFile = useCallback(
    async (file: File, expenseKey: string | null): Promise<StoredFile> => {
      try {
        const prepared = await prepareReceiptFile(file)
        const id = crypto.randomUUID()
        await waitingReceipts.put({
          id,
          userId,
          expenseKey,
          ...prepared,
          createdAt: new Date().toISOString(),
        })
        await uploadWaitingReceipts(db, userId, { only: id })
        await refresh()
        return { id }
      } catch (error) {
        if (error instanceof ReceiptFileError) return { problem: error.message }
        console.error('Couldn’t store the receipt', error)
        return { problem: 'Couldn’t save this file on your device. Try again.' }
      }
    },
    [db, userId, refresh],
  )

  const removeReceipt = useCallback(
    async (id: string) => {
      if (removing.current.has(id)) return
      removing.current.add(id)
      try {
        const removed = await discardReceipt(db, userId, id)
        await refresh()
        if (!removed) return
        offerUndo?.({
          message: 'Receipt removed',
          undo: async () => {
            await restoreReceipt(db, userId, id, removed.file)
            await refresh()
          },
        })
      } finally {
        removing.current.delete(id)
      }
    },
    [db, userId, refresh, offerUndo],
  )

  const retryUploads = useCallback(async () => {
    await uploadWaitingReceipts(db, userId, { retry: true })
    await refresh()
  }, [db, userId, refresh])

  const value = useMemo<ReceiptsContextValue | null>(
    () =>
      signedIn && !config?.receipts
        ? null
        : { signedIn, config, waiting, storeFile, removeReceipt, retryUploads },
    [signedIn, config, waiting, storeFile, removeReceipt, retryUploads],
  )
  return <ReceiptsContext.Provider value={value}>{children}</ReceiptsContext.Provider>
}

export function useReceipts(): ReceiptsContextValue | null {
  return useContext(ReceiptsContext)
}
