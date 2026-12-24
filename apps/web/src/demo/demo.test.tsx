import { cleanup, fireEvent, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestDatabase } from '@pancakemaker/ledger/test-db'
import { App } from '../App.js'
import { recordingContext, type DrawnText } from '../lib/year-story/test-canvas.js'
import { renderWithProviders, setupTestDb } from '../test-utils.js'

vi.mock('../db/wa-sqlite-db', () => ({
  createInMemoryDatabase: async () => createTestDatabase(),
}))

let drawn: DrawnText[]

beforeEach(async () => {
  await setupTestDb()
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-07-15T12:00:00') })
  vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('No network'))
  const recording = recordingContext()
  drawn = recording.drawn
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(recording.context as never)
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const show = (path = ''): void => {
  renderWithProviders(<App />, `/demo/chaos-goblin${path}`)
}
const title = (): Promise<HTMLElement> =>
  screen.findByRole('heading', { name: 'Chaos Goblin’s 2026 in pancakes' })

describe('the demo', () => {
  it('leads to the last full year in pancakes, and back', async () => {
    // #given
    show()

    // #when
    fireEvent.click(await screen.findByRole('link', { name: /See 2026 in pancakes/ }))

    // #then
    expect(await title()).toBeInTheDocument()
    fireEvent.click(await screen.findByRole('link', { name: 'Close' }))
    expect(await screen.findByRole('link', { name: /See 2026 in pancakes/ })).toBeInTheDocument()
  })

  it('shows the cards without the frame around them', async () => {
    show('/year/2026/pancakes')
    await title()
    expect(await screen.findByText('1 of 9')).toBeInTheDocument()
    expect(screen.queryByText('DEMO')).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Dashboard' })).not.toBeInTheDocument()
  })

  it('stays in the demo when the cards were the first page', async () => {
    show('/year/2026/pancakes')
    await title()
    expect(screen.getByRole('link', { name: 'Close' })).toHaveAttribute(
      'href',
      '/demo/chaos-goblin/year/2026',
    )
  })

  it('says on a picture whose year it is', async () => {
    show('/year/2026/pancakes')
    await screen.findByText('1 of 9')
    await vi.waitFor(() => expect(drawn.map(({ text }) => text)).toContain('Chaos Goblin, 2026'))
  })

  it('has the cards in the Yearly review, but no taxes to do', async () => {
    show('/year/2026')
    expect(await screen.findByRole('link', { name: /2026 in pancakes/ })).toHaveAttribute(
      'href',
      '/demo/chaos-goblin/year/2026/pancakes',
    )
    expect(screen.queryByRole('link', { name: /Close 2026/ })).not.toBeInTheDocument()
  })

  it('says what only the app has', async () => {
    show()
    expect(await screen.findByText(/receipts, also by email/)).toBeInTheDocument()
  })
})
