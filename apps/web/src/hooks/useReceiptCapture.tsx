import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { Button } from '../components/Button'
import { Modal } from '../components/Modal'
import { ReceiptForm } from '../components/ReceiptForm'
import { useDatabase } from '../db/DatabaseContext'
import { getScanChoice, setScanChoice, type ScanChoice } from '../lib/receipt-consent'
import { RECEIPT_ACCEPT } from '../lib/receipt-image'
import { scanIfChosen } from '../sync/receipt-scan'
import { useSync } from '../sync/SyncContext'
import { useAppState } from './useAppState'
import { useReceipts } from './useReceipts'

export interface ReceiptCaptureValue {
  addReceipt: () => void
  openReceipt: (id: string) => void
  progress: string
}

export const ReceiptCaptureContext = createContext<ReceiptCaptureValue | null>(null)

interface Notice {
  title: string
  lines: string[]
}

export function ReceiptCaptureProvider({ children }: { children: ReactNode }): ReactNode {
  const db = useDatabase()
  const app = useAppState()
  const navigate = useNavigate()
  const { notifyLocalChange, triggerSync, markPending } = useSync()
  const receipts = useReceipts()
  const input = useRef<HTMLInputElement>(null)
  const storing = useRef(false)
  const [openId, setOpenId] = useState<string | null>(null)
  const [asking, setAsking] = useState<File[] | null>(null)
  const [signInShown, setSignInShown] = useState(false)
  const [notice, setNotice] = useState<Notice | null>(null)
  const [progress, setProgress] = useState('')
  const available = receipts !== null
  const signedIn = receipts?.signedIn ?? false
  const scanningOffered = receipts?.config?.scanning ?? false

  async function store(files: File[]): Promise<void> {
    const failed: string[] = []
    const unscanned = new Set<string>()
    const single = files.length === 1
    storing.current = true
    if (!single) navigate('/receipts')
    try {
      for (const [i, file] of files.entries()) {
        setProgress(single ? 'Adding receipt…' : `Adding receipt ${i + 1} of ${files.length}…`)
        const stored = await receipts!.storeFile(file, null)
        if ('problem' in stored) {
          failed.push(`${file.name}: ${stored.problem}`)
        } else if (single) {
          // A receipt opened while this one uploaded stays; the new one waits in the tray.
          setOpenId((current) => current ?? stored.id)
        } else if (scanningOffered) {
          const problem = await scanIfChosen(db, app, stored.id)
          if (problem) unscanned.add(problem)
          markPending()
          notifyLocalChange(['receipts'])
        }
      }
      void triggerSync()
    } catch (error) {
      console.error('Couldn’t add receipts', error)
      failed.push('Couldn’t add every receipt. Check Receipts to review.')
    } finally {
      storing.current = false
      setProgress('')
      if (failed.length > 0) {
        const notScanned = [...unscanned].map((problem) => `Not scanned: ${problem}`)
        setNotice({ title: 'Not added', lines: [...new Set(failed), ...notScanned] })
      } else if (unscanned.size > 0) {
        setNotice({ title: 'Not scanned', lines: [...unscanned] })
      }
    }
  }

  function chosen(files: File[]): void {
    if (scanningOffered && getScanChoice(app.userId) === null) setAsking(files)
    else void store(files)
  }

  function answer(choice: ScanChoice): void {
    setScanChoice(app.userId, choice)
    const files = asking ?? []
    setAsking(null)
    void store(files)
  }

  const addReceipt = useCallback(() => {
    if (storing.current) return
    if (signedIn) input.current?.click()
    else setSignInShown(true)
  }, [signedIn])

  const value = useMemo<ReceiptCaptureValue | null>(
    () => (available ? { addReceipt, openReceipt: setOpenId, progress } : null),
    [available, addReceipt, progress],
  )

  return (
    <ReceiptCaptureContext.Provider value={value}>
      {children}
      <input
        ref={input}
        type="file"
        multiple
        tabIndex={-1}
        aria-hidden="true"
        aria-label="Choose receipts"
        accept={RECEIPT_ACCEPT}
        className="sr-only"
        onChange={(event) => {
          const files = [...(event.target.files ?? [])]
          event.target.value = ''
          if (files.length > 0) chosen(files)
        }}
      />
      <div role="status">
        {progress && (
          <p className="fixed inset-x-0 bottom-20 z-[60] mx-auto w-fit rounded-md bg-bg-elevated px-4 py-2 text-sm shadow-lg">
            {progress}
          </p>
        )}
      </div>
      {asking && (
        <Modal open title="Read receipts for you?" onClose={() => setAsking(null)}>
          <p className="text-sm text-text-secondary">
            Receipt images are sent to Anthropic, where Claude reads the date, total and vendor. You
            check everything before it’s saved. You can change this in Settings.
          </p>
          <div className="mt-4 flex flex-wrap gap-2">
            <Button onClick={() => answer('on')}>Read my receipts</Button>
            <Button variant="ghost" onClick={() => answer('off')}>
              Just attach them
            </Button>
          </div>
        </Modal>
      )}
      {signInShown && (
        <Modal open title="Add receipt" onClose={() => setSignInShown(false)}>
          <p className="text-sm text-text-secondary">
            Receipts need cloud sync, so they’re stored safely and show up on all your devices.
          </p>
          <Link to="/auth/login" className="mt-4 inline-block text-sm text-neon-cyan underline">
            Sign in
          </Link>
        </Modal>
      )}
      {notice && (
        <Modal open title={notice.title} onClose={() => setNotice(null)}>
          <ul className="space-y-2 text-sm text-neon-amber">
            {notice.lines.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </Modal>
      )}
      {openId && (
        <ReceiptForm
          key={openId}
          id={openId}
          scanning={scanningOffered && getScanChoice(app.userId) === 'on'}
          // A form that was closed can still finish later, after another receipt was opened.
          onClose={() => setOpenId((current) => (current === openId ? null : current))}
        />
      )}
    </ReceiptCaptureContext.Provider>
  )
}

export function useReceiptCapture(): ReceiptCaptureValue | null {
  return useContext(ReceiptCaptureContext)
}
