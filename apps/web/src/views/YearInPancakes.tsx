import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent,
  type ReactNode,
} from 'react'
import {
  Link,
  Navigate,
  useLocation,
  useNavigate,
  useParams,
  useSearchParams,
} from 'react-router-dom'
import { isMonth, localDateString } from '@pancakemaker/ledger/month'
import { Button } from '../components/Button'
import { ShareCardDialog, type Shown } from '../components/ShareCardDialog'
import { StoryCanvas, StoryText } from '../components/StoryCard'
import { useDemoContext, useRoutePrefix } from '../demo/demo-context'
import { useAppState } from '../hooks/useAppState'
import { useYearStory } from '../hooks/useYearStory'
import { reportScope, type ReportScope } from '../lib/reports'
import { FEWEST_EXPENSES, type StoryCard } from '../lib/year-story/cards'
import type { CardSetting } from '../lib/year-story/draw-card'

function Cards({ year, cards }: { year: string; cards: StoryCard[] }): ReactNode {
  const { baseCurrency } = useAppState()
  const owner = useDemoContext()?.name
  const [open, setOpen] = useState({ kind: cards[0].kind, place: 0 })
  const [isSharing, setIsSharing] = useState(false)
  const [shown, setShown] = useState<Shown>({ amounts: false, names: false })
  // A sync or a new exchange rate can add or take away the cards before it, or the card itself.
  const found = cards.findIndex(({ kind }) => kind === open.kind)
  const index = found === -1 ? Math.min(open.place, cards.length - 1) : found
  const list = useRef<HTMLDivElement>(null)
  const shareButton = useRef<HTMLButtonElement>(null)
  const scrollingTo = useRef<number | null>(null)
  const setting = useMemo<CardSetting>(
    () => ({
      year,
      owner,
      view: { amounts: true, names: true, voice: 'you', currency: baseCurrency },
    }),
    [year, owner, baseCurrency],
  )

  const goTo = useCallback(
    (next: number): void => {
      if (next < 0 || next >= cards.length || !list.current) return
      scrollingTo.current = next
      list.current.scrollLeft = next * list.current.clientWidth
      setOpen({ kind: cards[next].kind, place: next })
    },
    [cards],
  )

  useLayoutEffect(() => {
    if (index !== open.place) goTo(index)
  }, [index, open.place, goTo])

  // The page listens as soon as it shows.
  useLayoutEffect(() => {
    if (isSharing) return
    const steps: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1 }
    function onKeyDown(event: KeyboardEvent): void {
      const step = steps[event.key]
      if (!step || event.altKey || event.ctrlKey || event.metaKey) return
      event.preventDefault()
      goTo(index + step)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [goTo, index, isSharing])

  function press(step: number): void {
    const next = index + step
    goTo(next)
    // The button goes away at both ends, and the focus with it.
    if (next === 0 || next === cards.length - 1) shareButton.current?.focus()
  }

  function onScroll(): void {
    const { scrollLeft = 0, clientWidth = 0 } = list.current ?? {}
    if (clientWidth === 0) return
    // A hard swipe pulls past the first or last card.
    const place = Math.min(Math.max(0, Math.round(scrollLeft / clientWidth)), cards.length - 1)
    // On the way to a card, the ones it passes don't count.
    if (scrollingTo.current !== null && scrollingTo.current !== place) return
    scrollingTo.current = null
    setOpen({ kind: cards[place].kind, place })
  }
  const onTouch = (): void => {
    scrollingTo.current = null
  }

  return (
    <>
      <ol
        aria-hidden="true"
        data-testid="places"
        className="mx-auto flex w-full max-w-md gap-1.5 px-4"
      >
        {cards.map(({ kind }, place) => (
          <li
            key={kind}
            data-current={place === index || undefined}
            className="h-1 flex-1 rounded-full bg-border-dim data-current:bg-neon-cyan"
          />
        ))}
      </ol>
      <div aria-live="polite" className="sr-only">
        <p>
          {index + 1} of {cards.length}
        </p>
        <StoryText card={cards[index]} view={setting.view} />
      </div>
      <div
        ref={list}
        data-testid="cards"
        aria-hidden="true"
        tabIndex={-1}
        onScroll={onScroll}
        onPointerDown={onTouch}
        onWheel={onTouch}
        className="flex min-h-0 flex-1 snap-x snap-mandatory overflow-x-auto overscroll-x-contain outline-none [scrollbar-width:none] motion-safe:scroll-smooth"
      >
        {cards.map((card) => (
          <div
            key={card.kind}
            className="flex h-full w-full shrink-0 snap-center snap-always items-center justify-center px-4 py-3"
          >
            <StoryCanvas
              card={card}
              setting={setting}
              className="max-h-full max-w-full rounded-2xl border border-border-dim"
            />
          </div>
        ))}
      </div>
      <div className="mx-auto grid w-full max-w-md grid-cols-[1fr_auto_1fr] gap-2 px-4">
        {index > 0 && (
          <Button variant="ghost" className="min-h-11 justify-self-start" onClick={() => press(-1)}>
            Back
          </Button>
        )}
        <Button
          ref={shareButton}
          variant="secondary"
          className="col-start-2 min-h-11"
          onClick={() => setIsSharing(true)}
        >
          Share this card
        </Button>
        {index < cards.length - 1 && (
          <Button variant="ghost" className="min-h-11 justify-self-end" onClick={() => press(1)}>
            Next
          </Button>
        )}
      </div>
      {isSharing && (
        <ShareCardDialog
          card={cards[index]}
          year={year}
          owner={owner}
          currency={baseCurrency}
          shown={shown}
          onChange={setShown}
          onClose={() => setIsSharing(false)}
        />
      )}
    </>
  )
}

function Message({ children }: { children: ReactNode }): ReactNode {
  return (
    <div className="m-auto max-w-sm px-6 text-center text-sm text-text-secondary">{children}</div>
  )
}

function YearPage({ year, scope }: { year: string; scope: ReportScope }): ReactNode {
  const story = useYearStory(year, scope)
  const { search, key } = useLocation()
  const prefix = useRoutePrefix()
  const owner = useDemoContext()?.name
  const navigate = useNavigate()

  // Opening the review of another year moves the whole app to that year.
  function goBack(event: MouseEvent): void {
    const isFirstPage = key === 'default'
    if (isFirstPage) return
    event.preventDefault()
    navigate(-1)
  }

  function content(): ReactNode {
    if (story.name === 'loading') {
      return (
        <Message>
          <p role="status">Loading {year}…</p>
        </Message>
      )
    }
    if (story.name === 'failed') {
      return (
        <Message>
          <p role="alert" className="text-red-400">
            Couldn’t load {year}. Try again later.
          </p>
        </Message>
      )
    }
    if (story.cards.length === 0) {
      return (
        <Message>
          <p>
            Too few pancakes in {year} to tell a story. It takes at least {FEWEST_EXPENSES}.
          </p>
        </Message>
      )
    }
    return <Cards year={year} cards={story.cards} />
  }

  return (
    <main className="fixed inset-0 flex flex-col bg-bg-primary pt-[max(0.75rem,env(safe-area-inset-top))] pb-[max(0.75rem,env(safe-area-inset-bottom))]">
      <header className="mx-auto flex w-full max-w-md items-center justify-between px-4">
        <h1 className="font-mono text-sm font-semibold text-text-primary">
          {owner && `${owner}’s `}
          {year} in pancakes
        </h1>
        {scope !== 'all' && (
          <span className="ml-3 mr-auto text-xs text-text-secondary">
            {scope === 'business' ? 'Business' : 'Personal'}
          </span>
        )}
        <Link
          to={`${prefix}/year/${year}${search}`}
          replace
          onClick={goBack}
          aria-label="Close"
          className="-mr-2 inline-flex size-11 items-center justify-center rounded text-text-secondary hover:text-neon-cyan"
        >
          <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true">
            <path
              d="M15 5L5 15M5 5l10 10"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
            />
          </svg>
        </Link>
      </header>
      {content()}
    </main>
  )
}

export function YearInPancakes(): ReactNode {
  const { year = '' } = useParams<{ year: string }>()
  const [params] = useSearchParams()
  const prefix = useRoutePrefix()
  const scope = reportScope(params.get('scope'))
  if (!isMonth(`${year}-01`) || year > localDateString().slice(0, 4)) {
    return <Navigate to={`${prefix}/year`} replace />
  }
  return <YearPage key={`${year}/${scope}`} year={year} scope={scope} />
}
