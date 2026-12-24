import { useCallback, useEffect, useRef, useState } from 'react'
import type { ExportRange } from '@pancakemaker/ledger/queries'
import { useDatabase } from '../db/DatabaseContext'
import { makeTaxPack, type FileAccess, type TaxPackStep } from '../lib/tax-pack/make-tax-pack'
import { getStoredToken } from '../sync/api-client'
import { getReceiptsConfig } from '../sync/receipt-api'
import { useSync } from '../sync/SyncContext'
import { useAppState } from './useAppState'
import { useReceipts } from './useReceipts'

type Answer = 'retry' | 'continue'

export interface TaxPackMaker {
  /** Null while no pack is being made or shown. */
  step: TaxPackStep | null
  start: (range: ExportRange) => void
  answer: (answer: Answer) => void
  cancel: () => void
}

export function useTaxPack(): TaxPackMaker {
  const db = useDatabase()
  const { userId, baseCurrency } = useAppState()
  const { status, forceSync } = useSync()
  const receipts = useReceipts()
  const [step, setStep] = useState<TaxPackStep | null>(null)
  const underWay = useRef<AbortController | null>(null)
  const giveAnswer = useRef<((answer: Answer) => void) | null>(null)

  const cancel = useCallback(() => {
    underWay.current?.abort()
    underWay.current = null
    setStep(null)
  }, [])

  // A pack is for one person and one home currency, and leaving the page stops it.
  useEffect(() => cancel, [cancel, userId, baseCurrency])

  const start = (range: ExportRange): void => {
    cancel()
    const controller = new AbortController()
    underWay.current = controller
    void makeTaxPack({
      db,
      userId,
      homeCurrency: baseCurrency,
      range,
      sync: async () => (getStoredToken() ? forceSync() : status !== 'signed-out'),
      fileAccess: async (): Promise<FileAccess> => {
        if (!getStoredToken()) return 'signed-out'
        if (receipts) return 'ok'
        // The settings may still be loading, so ask. Without an answer, try the downloads.
        const config = await getReceiptsConfig()
        const storesReceipts = config.success ? config.data.receipts : config.status !== 404
        return storesReceipts ? 'ok' : 'not-set-up'
      },
      signal: controller.signal,
      show: setStep,
      ask: (question) =>
        new Promise((resolve, reject) => {
          controller.signal.addEventListener('abort', () => reject(controller.signal.reason))
          giveAnswer.current = resolve
          setStep(question)
        }),
    })
  }

  return { step, start, answer: (answer) => giveAnswer.current?.(answer), cancel }
}
