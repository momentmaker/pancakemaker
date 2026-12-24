import { useCallback, useMemo, useRef, useState, type ReactNode } from 'react'
import { downloadFile } from '../lib/export'
import { cardText, hasCategories } from '../lib/year-story/card-text'
import type { StoryCard } from '../lib/year-story/cards'
import type { CardSetting } from '../lib/year-story/draw-card'
import { Button } from './Button'
import { Modal } from './Modal'
import { StoryCanvas, StoryText } from './StoryCard'

export interface Shown {
  amounts: boolean
  names: boolean
}

const SWITCHES = [
  ['amounts', 'Show amounts'],
  ['names', 'Show names'],
] as const

const PNG = 'image/png'

function canSharePictures(): boolean {
  const file = new File(['x'], 'picture.png', { type: PNG })
  return typeof navigator.share === 'function' && navigator.canShare?.({ files: [file] }) === true
}

interface Picture {
  card: StoryCard
  setting: CardSetting
  file: File
}

interface ShareCardDialogProps {
  card: StoryCard
  year: string
  owner?: string
  currency: string
  shown: Shown
  onChange: (shown: Shown) => void
  onClose: () => void
}

/** Shows the picture of a card before it leaves the device. */
export function ShareCardDialog({
  card,
  year,
  owner,
  currency,
  shown,
  onChange,
  onClose,
}: ShareCardDialogProps): ReactNode {
  const { amounts, names } = shown
  const setting = useMemo<CardSetting>(
    () => ({ year, owner, view: { amounts, names, voice: 'me', currency } }),
    [year, owner, amounts, names, currency],
  )
  const [picture, setPicture] = useState<Picture | null>(null)
  const [canShare, setCanShare] = useState(canSharePictures)
  const [isSharing, setIsSharing] = useState(false)
  const [status, setStatus] = useState('')
  const drawings = useRef(0)
  const fileName = `${year}-in-pancakes.png`

  // Safari opens the share menu only right after a press, so the picture is made before.
  const onDrawn = useCallback(
    (canvas: HTMLCanvasElement): void => {
      const drawing = ++drawings.current
      canvas.toBlob((blob) => {
        if (drawing !== drawings.current) return
        if (blob) setPicture({ card, setting, file: new File([blob], fileName, { type: PNG }) })
        else setStatus('Couldn’t make the picture. Close this and try again.')
      }, PNG)
    },
    [card, setting, fileName],
  )
  const isCurrent = picture?.card === card && picture.setting === setting
  const file = isCurrent ? picture.file : null

  const changes = (name: keyof Shown): boolean => {
    const linesWith = (isOn: boolean): string =>
      cardText(card, { ...setting.view, [name]: isOn }).lines.join('\n')
    return linesWith(true) !== linesWith(false)
  }

  async function share(ready: File): Promise<void> {
    setIsSharing(true)
    setStatus('')
    try {
      await navigator.share({ files: [ready] })
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return
      setCanShare(false)
      setStatus('Couldn’t open the share menu. You can download the picture instead.')
    } finally {
      setIsSharing(false)
    }
  }

  function download(ready: File): void {
    downloadFile(ready, fileName, PNG)
    setStatus('Picture downloaded.')
  }

  return (
    <Modal open onClose={onClose} title="Share this card">
      <div className="space-y-3">
        <StoryCanvas
          card={card}
          setting={setting}
          onDrawn={onDrawn}
          className="mx-auto max-h-[46dvh] max-w-full rounded-xl border border-border-dim"
        />
        <div aria-live="polite" className="sr-only">
          <StoryText card={card} view={setting.view} />
        </div>
        <div>
          {SWITCHES.filter(([name]) => changes(name)).map(([name, label]) => (
            <label key={name} className="flex min-h-11 items-center gap-3 text-sm">
              <input
                type="checkbox"
                checked={shown[name]}
                onChange={(event) => onChange({ ...shown, [name]: event.target.checked })}
              />
              {label}
            </label>
          ))}
        </div>
        {hasCategories(card) && (
          <p className="text-xs text-text-secondary">
            The names of your categories are always in this picture.
          </p>
        )}
        <Button
          className="min-h-11 w-full"
          disabled={!file || isSharing}
          onClick={() => file && (canShare ? void share(file) : download(file))}
        >
          {canShare ? 'Share' : 'Download'}
        </Button>
        {status && (
          <p role="status" className="text-sm text-text-secondary">
            {status}
          </p>
        )}
      </div>
    </Modal>
  )
}
