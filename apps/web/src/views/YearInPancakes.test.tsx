import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react'
import { Link, Route, Routes, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createExpense, getCategoriesByRoute, getPanelsByRoute } from '@pancakemaker/ledger/queries'
import { recordingContext, type DrawnText } from '../lib/year-story/test-canvas.js'
import { getTestDb, renderWithProviders, setupTestDb } from '../test-utils.js'
import { YearInPancakes } from './YearInPancakes.js'
import { YearView } from './YearView.js'

let drawn: DrawnText[]

beforeEach(async () => {
  await setupTestDb()
  const recording = recordingContext()
  drawn = recording.drawn
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(recording.context as never)
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

async function spend(
  date: string,
  { route = 'personal', name = 'Corner Cafe', currency = 'USD', category = 0 } = {},
) {
  const { db, state } = getTestDb()
  const routeId = route === 'personal' ? state.personalRouteId : state.businessRouteId
  const [panel] = await getPanelsByRoute(db, routeId)
  const categories = await getCategoriesByRoute(db, routeId)
  const place = { panelId: panel.id, categoryId: categories[category].id }
  await createExpense(db, { ...place, amount: 1000, currency, date, description: name })
}

async function spendEachMonth(year: string, options = {}): Promise<void> {
  for (let month = 1; month <= 12; month++) {
    await spend(`${year}-${String(month).padStart(2, '0')}-10`, options)
  }
}

function Address() {
  const { pathname, search } = useLocation()
  return <p data-testid="address">{pathname + search}</p>
}

function show(address = '/year/2025/pancakes'): void {
  renderWithProviders(
    <>
      <Address />
      <Routes>
        <Route path="/year/:year/pancakes" element={<YearInPancakes />} />
        <Route path="/year/:year" element={<YearView />} />
        <Route path="/year" element={<Link to="/year/2025/pancakes">Look back</Link>} />
      </Routes>
    </>,
    address,
  )
}

const press = (name: string): void => {
  fireEvent.click(screen.getByRole('button', { name }))
}
const first = (): Promise<HTMLElement> => screen.findByText('1 of 6')

describe('moving through the cards', () => {
  beforeEach(async () => {
    await spendEachMonth('2025')
  })

  it('starts on the cover, with nothing before it', async () => {
    show()
    expect(await first()).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '2025 in pancakes', level: 2 })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Back' })).not.toBeInTheDocument()
  })

  it('goes on with Next and back with Back', async () => {
    // #given
    show()
    await first()

    // #when / #then
    press('Next')
    expect(screen.getByText('2 of 6')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'You flipped 12 pancakes' })).toBeInTheDocument()
    press('Back')
    expect(screen.getByText('1 of 6')).toBeInTheDocument()
  })

  it('moves with the arrow keys, and stops at both ends', async () => {
    // #given
    show()
    await first()

    // #when / #then
    fireEvent.keyDown(document.body, { key: 'ArrowLeft' })
    expect(screen.getByText('1 of 6')).toBeInTheDocument()
    for (let each = 0; each < 9; each++) fireEvent.keyDown(document.body, { key: 'ArrowRight' })
    expect(screen.getByText('6 of 6')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Next' })).not.toBeInTheDocument()
    fireEvent.keyDown(document.body, { key: 'ArrowLeft' })
    expect(screen.getByText('5 of 6')).toBeInTheDocument()
  })

  it('keeps the focus among the buttons when Next goes away', async () => {
    // #given
    show()
    await first()
    for (let each = 0; each < 4; each++) press('Next')

    // #when
    screen.getByRole('button', { name: 'Next' }).focus()
    press('Next')

    // #then
    expect(screen.getByText('6 of 6')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Share this card' })).toHaveFocus()
  })

  it('follows a swipe', async () => {
    // #given
    show()
    await first()
    const cards = screen.getByTestId('cards')
    Object.defineProperty(cards, 'clientWidth', { value: 300 })

    // #when
    cards.scrollLeft = 610
    fireEvent.scroll(cards)

    // #then
    expect(screen.getByText('3 of 6')).toBeInTheDocument()
  })

  it.each([
    [-200, '1 of 6'],
    [1700, '6 of 6'],
  ])('stays on a card when it is pulled past the end, to %s', async (left, place) => {
    // #given
    show()
    await first()
    const cards = screen.getByTestId('cards')
    Object.defineProperty(cards, 'clientWidth', { value: 300 })
    Object.defineProperty(cards, 'scrollLeft', { value: left })

    // #when
    fireEvent.scroll(cards)

    // #then
    expect(screen.getByText(place)).toBeInTheDocument()
  })

  it('isn’t thrown back by the scrolling that Next starts', async () => {
    // #given
    show()
    await first()
    const cards = screen.getByTestId('cards')
    Object.defineProperty(cards, 'clientWidth', { value: 300 })

    // #when
    press('Next')
    cards.scrollLeft = 20
    fireEvent.scroll(cards)
    press('Next')

    // #then
    expect(screen.getByText('3 of 6')).toBeInTheDocument()
  })

  it('marks the place', async () => {
    show()
    await first()
    press('Next')
    const places = [...screen.getByTestId('places').children]
    expect(places.map((place) => place.hasAttribute('data-current'))).toEqual([
      false,
      true,
      false,
      false,
      false,
      false,
    ])
  })

  it('draws every card with its names and amounts', async () => {
    show()
    await first()
    await waitFor(() => {
      const texts = drawn.map(({ text }) => text)
      expect(texts).toContain('Corner Cafe')
      expect(texts).toContain('$10.00')
    })
  })
})

describe('sharing a card', () => {
  const box = (name: string): HTMLInputElement =>
    screen.getByRole('checkbox', { name, hidden: true })

  beforeEach(async () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(() => undefined)
    await spendEachMonth('2025')
    show()
    await first()
    press('Next')
    press('Next')
  })

  it('shows the card that is open, and keeps it there', () => {
    press('Share this card')
    expect(screen.getByText('One name came back 12 times.')).toBeInTheDocument()
    fireEvent.keyDown(document.body, { key: 'ArrowRight' })
    expect(screen.getByText('3 of 6')).toBeInTheDocument()
  })

  it('remembers the switches for the next card', () => {
    // #given
    press('Share this card')
    fireEvent.click(box('Show names'))
    fireEvent.click(screen.getByRole('button', { name: 'Close', hidden: true }))

    // #when
    press('Next')
    press('Share this card')

    // #then
    expect(box('Show names').checked).toBe(true)
    expect(box('Show amounts').checked).toBe(false)
  })
})

describe('when the exchange rates come later', () => {
  it('stays on the open card, also while it is being shared', async () => {
    // #given
    let answer = (_response: Response): void => undefined
    const rates = new Promise<Response>((resolve) => (answer = resolve))
    vi.spyOn(globalThis, 'fetch').mockReturnValue(rates)
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(() => undefined)
    await spendEachMonth('2025', { currency: 'EUR' })
    await spend('2025-03-01', { currency: 'EUR', category: 1 })
    show()
    await screen.findByText('1 of 5')
    const cards = screen.getByTestId('cards')
    Object.defineProperty(cards, 'clientWidth', { value: 300 })
    press('Next')
    press('Next')
    press('Share this card')
    expect(screen.getByText('One name came back 13 times.')).toBeInTheDocument()

    // #when
    answer(Response.json({ base: 'USD', date: '2026-12-24', rates: { EUR: 0.8 } }))

    // #then
    expect(await screen.findByText('4 of 7')).toBeInTheDocument()
    expect(screen.getByText('One name came back 13 times.')).toBeInTheDocument()
    expect(cards.scrollLeft).toBe(900)
  })
})

describe('the way in and out', () => {
  beforeEach(async () => {
    await spendEachMonth('2025', { route: 'business' })
    await spend('2025-03-01')
  })

  it('is opened from the Yearly review, and leads back with the same choices', async () => {
    // #given
    show('/year/2025?scope=business&month=2025-06')

    // #when
    fireEvent.click(await screen.findByRole('link', { name: /2025 in pancakes/ }))

    // #then
    await first()
    expect(screen.getByText('Business')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('link', { name: 'Close' }))
    expect(screen.getByTestId('address')).toHaveTextContent(
      '/year/2025?scope=business&month=2025-06',
    )
  })

  it('leads back to any other page it was opened from', async () => {
    // #given
    show('/year')
    fireEvent.click(screen.getByRole('link', { name: 'Look back' }))
    await screen.findByText(/^1 of/)

    // #when
    fireEvent.click(screen.getByRole('link', { name: 'Close' }))

    // #then
    expect(screen.getByTestId('address')).toHaveTextContent(/^\/year$/)
  })

  it('leads to the Yearly review when it was the first page', async () => {
    show('/year/2025/pancakes?scope=business')
    await first()
    fireEvent.click(screen.getByRole('link', { name: 'Close' }))
    expect(screen.getByTestId('address')).toHaveTextContent('/year/2025?scope=business')
  })

  it('counts only the chosen scope', async () => {
    show('/year/2025/pancakes?scope=business')
    await first()
    press('Next')
    expect(screen.getByRole('heading', { name: 'You flipped 12 pancakes' })).toBeInTheDocument()
  })
})

describe('the running year', () => {
  it('goes up to today, and so does the year before', async () => {
    // #given
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-06-20T12:00:00') })
    await spendEachMonth('2025')
    await spendEachMonth('2026')
    for (const day of ['11', '12', '13', '14', '15']) await spend(`2026-06-${day}`)

    // #when
    show('/year/2026/pancakes')

    // #then
    await screen.findByText('So far, up to June 20')
    press('Next')
    expect(screen.getByRole('heading', { name: 'You flipped 11 pancakes' })).toBeInTheDocument()
    expect(screen.getByText('By June 20, 2025, it was 6.')).toBeInTheDocument()
  })
})

describe('without a story', () => {
  it('says so in a year with too few expenses', async () => {
    await spend('2025-01-10')
    show()
    expect(await screen.findByText(/Too few pancakes in 2025/)).toBeInTheDocument()
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Close' })).toHaveAttribute('href', '/year/2025')
  })

  it.each(['x', '2025-01', '9999'])('leaves for the Yearly review from the year %s', (year) => {
    show(`/year/${year}/pancakes`)
    expect(screen.getByText('Look back')).toBeInTheDocument()
  })

  it('says when it couldn’t be loaded', async () => {
    // #given
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    vi.spyOn(getTestDb().db, 'query').mockRejectedValue(new Error('No database'))

    // #when
    show()

    // #then
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Couldn’t load 2025'))
  })
})
