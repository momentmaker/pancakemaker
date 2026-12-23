import { useState } from 'react'
import type { LensExpenseRow } from '@pancakemaker/ledger/lenses'
import { downloadFile } from '../lib/export'
import { formatLensRecap, makeRecapCard } from '../lib/lens-recap'
import { Button } from './Button'
import { FormInput } from './FormInput'
import { Modal } from './Modal'

export function LensRecap({ name, rows }: { name: string; rows: LensExpenseRow[] }) {
  const [open, setOpen] = useState(false)
  const [title, setTitle] = useState(name.replaceAll('-', ' '))
  const [daily, setDaily] = useState(false)
  const [largest, setLargest] = useState(false)
  const [status, setStatus] = useState('')
  const text = open ? formatLensRecap(title, rows, { daily, largest }) : ''

  async function copyRecap() {
    try {
      await navigator.clipboard.writeText(text)
      setStatus('Recap copied.')
    } catch {
      setStatus('You can select the recap text or download it.')
    }
  }

  async function downloadCard() {
    try {
      const card = await makeRecapCard(text)
      downloadFile(card, 'pancakemaker-recap.png', 'image/png')
      setStatus('Recap card downloaded.')
    } catch (error) {
      setStatus(error instanceof Error ? error.message : 'Try downloading the recap as text.')
    }
  }

  return (
    <>
      <Button
        variant="secondary"
        onClick={() => {
          setStatus('')
          setOpen(true)
        }}
      >
        Share recap
      </Button>
      <Modal open={open} onClose={() => setOpen(false)} title="Share recap">
        <div className="space-y-3">
          <FormInput
            label="Recap title"
            value={title}
            maxLength={100}
            onChange={(event) => setTitle(event.target.value)}
          />
          <div className="space-y-2 text-sm">
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={daily}
                onChange={(event) => setDaily(event.target.checked)}
              />
              Include daily totals
            </label>
            <label className="flex items-center gap-2">
              <input
                type="checkbox"
                checked={largest}
                onChange={(event) => setLargest(event.target.checked)}
              />
              Include largest expense amount
            </label>
          </div>
          <label className="block text-xs text-text-secondary" htmlFor="recap-preview">
            Share preview
          </label>
          <textarea
            id="recap-preview"
            readOnly
            rows={7}
            value={text}
            className="w-full rounded border border-border-dim bg-bg-primary p-3 font-mono text-sm"
          />
          <div className="flex flex-wrap gap-2">
            {!!navigator.share && (
              <Button
                onClick={async () => {
                  try {
                    await navigator.share({ text })
                  } catch (error) {
                    if (!(error instanceof DOMException && error.name === 'AbortError'))
                      setStatus('Try copying or downloading the recap.')
                  }
                }}
              >
                Share
              </Button>
            )}
            <Button variant="secondary" onClick={copyRecap}>
              Copy recap
            </Button>
            <Button variant="secondary" onClick={downloadCard}>
              Download card
            </Button>
            <Button
              variant="ghost"
              onClick={() => downloadFile(text, 'pancakemaker-recap.txt', 'text/plain')}
            >
              Download text
            </Button>
          </div>
          {status && (
            <p role="status" className="text-sm text-text-muted">
              {status}
            </p>
          )}
        </div>
      </Modal>
    </>
  )
}
