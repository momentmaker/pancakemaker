import { useEffect, useRef, type ReactNode } from 'react'
import { cardText, type CardView } from '../lib/year-story/card-text'
import type { StoryCard } from '../lib/year-story/cards'
import {
  CARD_HEIGHT,
  CARD_WIDTH,
  drawCard,
  loadCardFonts,
  type CardSetting,
} from '../lib/year-story/draw-card'

interface StoryCanvasProps {
  card: StoryCard
  setting: CardSetting
  className?: string
}

/** The drawing of a card. Give it a StoryText too, because nobody can read a drawing out loud. */
export function StoryCanvas({ card, setting, className }: StoryCanvasProps): ReactNode {
  const canvas = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    let active = true
    const draw = (): void => {
      const context = canvas.current?.getContext('2d')
      if (active && context) drawCard(context, card, setting)
    }
    draw()
    void loadCardFonts(card, setting).then(draw)
    return () => {
      active = false
    }
  }, [card, setting])

  return (
    <canvas
      ref={canvas}
      width={CARD_WIDTH}
      height={CARD_HEIGHT}
      aria-hidden="true"
      className={className}
    />
  )
}

export function StoryText({ card, view }: { card: StoryCard; view: CardView }): ReactNode {
  const { title, lines } = cardText(card, view)
  return (
    <>
      <h2>{title}</h2>
      {lines.map((line, place) => (
        <p key={place}>{line}</p>
      ))}
    </>
  )
}
