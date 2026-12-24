import { useState, type ReactNode } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { downloadFile } from '../lib/export.js'
import type { StoryCard } from '../lib/year-story/cards.js'
import { recordingContext, type DrawnText } from '../lib/year-story/test-canvas.js'
import { ShareCardDialog, type Shown } from './ShareCardDialog.js'

vi.mock('../lib/export', async (original) => ({
  ...(await original<object>()),
  downloadFile: vi.fn(),
}))

const BIGGEST: StoryCard = {
  kind: 'biggest',
  name: 'Example Hotel',
  category: 'Travel',
  month: '2026-06',
  amount: 90000,
  currency: 'USD',
  withoutRate: false,
}
const QUIET: StoryCard = { kind: 'quiet', days: 9, from: '2026-03', to: '2026-03' }

let drawn: DrawnText[]
let pictures: ((blob: Blob | null) => void)[]
let share: ReturnType<typeof vi.fn>

beforeEach(() => {
  const recording = recordingContext()
  drawn = recording.drawn
  pictures = []
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(recording.context as never)
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((done) => pictures.push(done))
  share = vi.fn().mockResolvedValue(undefined)
  Object.assign(navigator, { share, canShare: () => true })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.mocked(downloadFile).mockClear()
  Object.assign(navigator, { share: undefined, canShare: undefined })
})

function Dialog({ card }: { card: StoryCard }): ReactNode {
  const [shown, setShown] = useState<Shown>({ amounts: false, names: false })
  return (
    <ShareCardDialog
      card={card}
      year="2026"
      currency="USD"
      shown={shown}
      onChange={setShown}
      onClose={() => undefined}
    />
  )
}

/** Opens the dialog and lets the pictures so far be done. */
async function show(card = BIGGEST): Promise<void> {
  render(<Dialog card={card} />)
  await settle()
  finish('open')
}

const settle = (): Promise<void> => act(async () => undefined)
const finish = (content: string, place = pictures.length - 1): void =>
  act(() => pictures[place](new Blob([content], { type: 'image/png' })))
const toggle = (name: string): void => {
  fireEvent.click(screen.getByRole('checkbox', { name, hidden: true }))
}
const button = (name: string): HTMLElement => screen.getByRole('button', { name, hidden: true })
const sharedFile = (): File => (share.mock.calls[0][0] as { files: File[] }).files[0]

describe('what the picture shows', () => {
  it('starts without the amount and the name', async () => {
    await show()
    expect(screen.getByText('My biggest pancake')).toBeInTheDocument()
    expect(screen.queryByText('Example Hotel')).not.toBeInTheDocument()
    expect(screen.queryByText('$900.00')).not.toBeInTheDocument()
    expect(drawn.map(({ text }) => text)).not.toContain('Example Hotel')
  })

  it('adds the one that is switched on', async () => {
    // #given
    await show()
    drawn.length = 0

    // #when
    toggle('Show names')

    // #then
    expect(screen.getByText('Example Hotel')).toBeInTheDocument()
    expect(screen.queryByText('$900.00')).not.toBeInTheDocument()
    expect(drawn.map(({ text }) => text)).toContain('Example Hotel')
  })

  it('has no switch that would change nothing', async () => {
    await show(QUIET)
    expect(screen.queryByRole('checkbox', { hidden: true })).not.toBeInTheDocument()
    expect(screen.queryByText(/categories/)).not.toBeInTheDocument()
  })

  it('says when categories are in it', async () => {
    await show()
    expect(screen.getByText(/names of your categories/)).toBeInTheDocument()
  })
})

describe('sharing', () => {
  it('waits for the picture', async () => {
    render(<Dialog card={BIGGEST} />)
    await settle()
    expect(button('Share')).toBeDisabled()
    finish('open')
    expect(button('Share')).toBeEnabled()
  })

  it('hands over the picture with a neutral name, and nothing else', async () => {
    // #given
    await show()

    // #when
    fireEvent.click(button('Share'))
    await settle()

    // #then
    expect(Object.keys(share.mock.calls[0][0] as object)).toEqual(['files'])
    expect(sharedFile().name).toBe('2026-in-pancakes.png')
    expect(sharedFile().type).toBe('image/png')
  })

  it('never shares a picture from before the last change', async () => {
    // #given
    await show()
    toggle('Show amounts')
    await settle()
    const withAmounts = pictures.length - 1
    toggle('Show amounts')
    await settle()
    expect(button('Share')).toBeDisabled()

    // #when
    finish('without', pictures.length - 1)
    finish('with amounts', withAmounts)
    fireEvent.click(button('Share'))
    await settle()

    // #then
    expect(sharedFile().size).toBe('without'.length)
  })

  it('waits again when a sync changes the card', async () => {
    // #given
    const { rerender } = render(<Dialog card={BIGGEST} />)
    await settle()
    finish('before')

    // #when
    rerender(<Dialog card={{ ...BIGGEST, category: 'Meals' }} />)

    // #then
    expect(screen.getByText('It landed in June, in Meals.')).toBeInTheDocument()
    expect(button('Share')).toBeDisabled()
  })

  it('says nothing when the menu is canceled', async () => {
    share.mockRejectedValue(new DOMException('No', 'AbortError'))
    await show()
    fireEvent.click(button('Share'))
    await settle()
    expect(screen.queryByRole('status', { hidden: true })).not.toBeInTheDocument()
    expect(button('Share')).toBeEnabled()
  })

  it('offers the download when the menu doesn’t open', async () => {
    // #given
    share.mockRejectedValue(new DOMException('No', 'NotAllowedError'))
    await show()

    // #when
    fireEvent.click(button('Share'))

    // #then
    await waitFor(() => expect(button('Download')).toBeEnabled())
    expect(screen.getByRole('status', { hidden: true })).toHaveTextContent(
      'Couldn’t open the share menu',
    )
  })

  it('downloads where a picture can’t be shared', async () => {
    // #given
    Object.assign(navigator, { canShare: () => false })
    await show()

    // #when
    fireEvent.click(button('Download'))

    // #then
    expect(downloadFile).toHaveBeenCalledWith(expect.any(File), '2026-in-pancakes.png', 'image/png')
    expect(share).not.toHaveBeenCalled()
  })

  it('says when there is no picture', async () => {
    render(<Dialog card={BIGGEST} />)
    await settle()
    act(() => pictures.at(-1)?.(null))
    expect(screen.getByRole('status', { hidden: true })).toHaveTextContent(
      'Couldn’t make the picture',
    )
  })
})
