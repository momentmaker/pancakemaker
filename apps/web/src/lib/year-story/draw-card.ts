import { wrapText } from '../wrap-text'
import { cardText, type CardView } from './card-text'
import type { StoryCard, StoryLayer } from './cards'
import { drawScene, SCENE_HEIGHT } from './draw-scene'

export const CARD_WIDTH = 1080
export const CARD_HEIGHT = 1920
export const CARD_MARGIN = 96

const TITLE = { font: "700 100px 'Inter Variable', system-ui, sans-serif", height: 114, most: 3 }
const LINE = { font: "500 50px 'Inter Variable', system-ui, sans-serif", height: 66, most: 3 }
const FOOTER = { font: "500 34px 'JetBrains Mono Variable', ui-monospace, monospace", y: 1782 }
const TEXT_END = 1700
const SCENE_TOP = 150
const GAP = { title: 34, line: 20, scene: 90 }
const DOT = { radius: 15, indent: 56 }

const ACCENTS: Record<StoryCard['kind'], string> = {
  cover: '0, 255, 204',
  flipped: '251, 191, 36',
  stack: '192, 132, 252',
  regular: '249, 115, 22',
  biggest: '255, 107, 157',
  quiet: '56, 189, 248',
  changed: '163, 230, 53',
  steady: '232, 121, 249',
  summary: '0, 255, 204',
}

export interface CardSetting {
  year: string
  /** Whose year it is. Only the demo says so. */
  owner?: string
  view: CardView
}

/** Puts a card on a canvas of CARD_WIDTH by CARD_HEIGHT, for the page and for the picture. */
export function drawCard(
  context: CanvasRenderingContext2D,
  card: StoryCard,
  { year, owner, view }: CardSetting,
): void {
  const { title, lines } = cardText(card, view)
  const wrap = (text: string, style: typeof TITLE, indent = 0): string[] => {
    context.font = style.font
    const width = CARD_WIDTH - 2 * CARD_MARGIN - indent
    return wrapText(text, (part) => context.measureText(part).width <= width, style.most)
  }
  const dots: StoryLayer[] = card.kind === 'stack' ? card.layers : []
  const indent = dots.length > 0 ? DOT.indent : 0
  const titleRows = wrap(title, TITLE)
  const paragraphs = lines.map((line) => wrap(line, LINE, indent))
  const rowCount = paragraphs.reduce((sum, rows) => sum + rows.length, 0)
  const textTop =
    TEXT_END -
    titleRows.length * TITLE.height -
    GAP.title -
    rowCount * LINE.height -
    (paragraphs.length - 1) * GAP.line

  context.fillStyle = '#0a0a0f'
  context.fillRect(0, 0, CARD_WIDTH, CARD_HEIGHT)
  const room = textTop - GAP.scene - SCENE_TOP
  const center = SCENE_TOP + room / 2
  const glow = context.createRadialGradient(CARD_WIDTH / 2, center, 0, CARD_WIDTH / 2, center, 900)
  glow.addColorStop(0, `rgba(${ACCENTS[card.kind]}, 0.2)`)
  glow.addColorStop(1, `rgba(${ACCENTS[card.kind]}, 0)`)
  context.fillStyle = glow
  context.fillRect(0, 0, CARD_WIDTH, CARD_HEIGHT)

  const scale = Math.min(1, room / SCENE_HEIGHT)
  context.save()
  context.translate(CARD_WIDTH / 2, center + (SCENE_HEIGHT * scale) / 2)
  context.scale(scale, scale)
  drawScene(context, card)
  context.restore()

  context.textBaseline = 'top'
  context.textAlign = 'left'
  let y = textTop
  const write = (rows: string[], { font, height }: typeof TITLE, x: number): void => {
    context.font = font
    for (const row of rows) {
      context.fillText(row, x, y)
      y += height
    }
  }
  context.fillStyle = '#e8e8f0'
  write(titleRows, TITLE, CARD_MARGIN)
  y += GAP.title
  for (const [index, rows] of paragraphs.entries()) {
    if (dots[index]) {
      context.fillStyle = dots[index].color
      context.beginPath()
      context.arc(CARD_MARGIN + DOT.radius, y + LINE.height / 2 - 6, DOT.radius, 0, 2 * Math.PI)
      context.fill()
    }
    context.fillStyle = '#b9b9d0'
    write(rows, LINE, CARD_MARGIN + indent)
    y += GAP.line
  }

  const name = owner ? `${owner}, ${year}` : `${year} in pancakes`
  const site = 'pancakemaker.com'
  context.font = FOOTER.font
  context.fillStyle = '#8888aa'
  if (title !== name) context.fillText(name, CARD_MARGIN, FOOTER.y)
  const siteWidth = context.measureText(site).width
  context.fillText(site, CARD_WIDTH - CARD_MARGIN - siteWidth, FOOTER.y)
}

/** The app loads a font only once it is used, and a canvas doesn't wait for that. */
export async function loadCardFonts(card: StoryCard, { view }: CardSetting): Promise<void> {
  if (!document.fonts) return
  const { title, lines } = cardText(card, view)
  const text = [title, ...lines].join(' ')
  await Promise.allSettled([TITLE, LINE, FOOTER].map(({ font }) => document.fonts.load(font, text)))
}
