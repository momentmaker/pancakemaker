import type { StoryCard, StoryLayer } from './cards'

/** Scenes are up to 860 wide, with x = 0 in the middle, and go up from y = 0. */
export const SCENE_HEIGHT = 860

const GOLDEN = '#eeb161'
const BUTTER = '#ffe28a'
const SYRUP = '#a8500f'
const PAN = '#23233f'
const PAN_EDGE = '#45456e'
const FLATTEN = 0.2
// No pile is perfectly straight.
const WOBBLE = [0, 7, -5, 4]
const FULL_TURN = 2 * Math.PI

type Context = CanvasRenderingContext2D

function ellipse(context: Context, x: number, y: number, width: number, height: number): void {
  context.beginPath()
  context.ellipse(x, y, width / 2, height / 2, 0, 0, FULL_TURN)
}

interface Pancake {
  x?: number
  /** The middle of its upper side. */
  top: number
  width: number
  thickness: number
  color?: string
}

function pancake(
  context: Context,
  { x = 0, top, width, thickness, color = GOLDEN }: Pancake,
): void {
  const [left, right] = [x - width / 2, x + width / 2]
  const bulge = thickness * 0.22
  const depth = (width * FLATTEN) / 2
  context.beginPath()
  context.moveTo(left, top)
  context.quadraticCurveTo(left - bulge, top + thickness / 2, left, top + thickness)
  context.bezierCurveTo(
    left + width * 0.08,
    top + thickness + depth * 1.33,
    right - width * 0.08,
    top + thickness + depth * 1.33,
    right,
    top + thickness,
  )
  context.quadraticCurveTo(right + bulge, top + thickness / 2, right, top)
  context.closePath()
  context.fillStyle = color
  context.fill()
  context.fillStyle = 'rgba(20, 8, 30, 0.34)'
  context.fill()
  ellipse(context, x, top, width, width * FLATTEN)
  context.fillStyle = color
  context.fill()
  ellipse(context, x, top, width * 0.86, width * FLATTEN * 0.82)
  context.fillStyle = 'rgba(255, 255, 255, 0.16)'
  context.fill()
}

function plate(context: Context, y: number, width: number): void {
  ellipse(context, 0, y + 16, width, width * FLATTEN * 0.8)
  context.fillStyle = PAN_EDGE
  context.fill()
  ellipse(context, 0, y, width, width * FLATTEN * 0.8)
  context.fillStyle = PAN
  context.fill()
}

function syrupAndButter(context: Context, top: number, width: number): void {
  context.fillStyle = SYRUP
  ellipse(context, 0, top, width * 0.66, width * FLATTEN * 0.64)
  context.fill()
  for (const [at, length] of [
    [-0.2, 74],
    [0.03, 118],
    [0.24, 58],
  ]) {
    context.beginPath()
    context.roundRect(at * width - 17, top + 6, 34, width * 0.07 + length, 17)
    context.fill()
  }
  context.fillStyle = '#e8bf55'
  context.beginPath()
  context.moveTo(-62, top - 18)
  context.lineTo(0, top + 6)
  context.lineTo(62, top - 18)
  context.lineTo(62, top - 44)
  context.lineTo(-62, top - 44)
  context.fill()
  context.fillStyle = BUTTER
  context.beginPath()
  context.moveTo(-62, top - 44)
  context.lineTo(0, top - 20)
  context.lineTo(62, top - 44)
  context.lineTo(0, top - 68)
  context.fill()
}

/** Every layer is a pile of pancakes, the more of them the larger its part. */
function stack(context: Context, layers: StoryLayer[], gap: number): void {
  const shown = layers.length > 0 ? layers : [{ name: '', color: GOLDEN, amount: 1 }]
  const total = shown.reduce((sum, { amount }) => sum + amount, 0)
  const piles = shown.map(({ color, amount }) => ({
    color,
    size: Math.max(1, Math.round((amount / total) * 11)),
  }))
  const count = piles.reduce((sum, { size }) => sum + size, 0)
  const thickness = Math.min(46, (560 - (piles.length - 1) * gap) / count)
  plate(context, -90, 800)
  let top = -110
  let index = 0
  for (const { color, size } of piles) {
    for (let each = 0; each < size; each++) {
      top -= thickness
      pancake(context, { x: WOBBLE[index % 4], top, width: 640 - index * 9, thickness, color })
      index += 1
    }
    top -= gap
  }
  syrupAndButter(context, top + gap, 640 - index * 9)
}

function griddle(context: Context, y: number): void {
  context.strokeStyle = PAN_EDGE
  context.lineCap = 'round'
  context.lineWidth = 40
  context.beginPath()
  context.moveTo(250, y + 10)
  context.lineTo(410, y - 46)
  context.stroke()
  ellipse(context, -60, y + 30, 680, 170)
  context.fillStyle = PAN_EDGE
  context.fill()
  ellipse(context, -60, y, 680, 170)
  context.fillStyle = PAN
  context.fill()
  ellipse(context, -60, y + 6, 590, 132)
  context.fillStyle = '#16162a'
  context.fill()
}

function flipping(context: Context): void {
  griddle(context, -130)
  context.strokeStyle = 'rgba(251, 191, 36, 0.55)'
  context.lineWidth = 12
  context.lineCap = 'round'
  for (const side of [-1, 1]) {
    context.beginPath()
    context.arc(
      -60,
      -350,
      330,
      side === -1 ? 0.86 * Math.PI : 0.14 * Math.PI,
      side === -1 ? 1.12 * Math.PI : -0.12 * Math.PI,
      side === 1,
    )
    context.stroke()
  }
  context.save()
  context.translate(-60, -590)
  context.rotate(-0.32)
  pancake(context, { top: -40, width: 460, thickness: 84 })
  context.restore()
}

function discFromAbove(context: Context, x: number, y: number, radius: number): void {
  context.fillStyle = '#c47f35'
  ellipse(context, x, y, 2 * radius, 2 * radius)
  context.fill()
  context.fillStyle = GOLDEN
  ellipse(context, x, y, 1.76 * radius, 1.76 * radius)
  context.fill()
}

function manyVisits(context: Context, count: number): void {
  const shown = Math.min(count, 100)
  const columns = Math.ceil(Math.sqrt(shown))
  const rows = Math.ceil(shown / columns)
  const cell = Math.min(760 / columns, 190)
  for (let index = 0; index < shown; index++) {
    const row = Math.floor(index / columns)
    const inRow = row === rows - 1 ? shown - row * columns : columns
    const x = ((index % columns) - (inRow - 1) / 2) * cell
    const y = -430 + (row - (rows - 1) / 2) * cell
    discFromAbove(context, x, y, cell * 0.42)
    context.fillStyle = BUTTER
    context.save()
    context.translate(x, y)
    context.rotate(0.4)
    context.fillRect(-cell * 0.09, -cell * 0.09, cell * 0.18, cell * 0.18)
    context.restore()
  }
}

function hugePancake(context: Context): void {
  discFromAbove(context, 0, -430, 400)
  context.fillStyle = SYRUP
  context.beginPath()
  for (let step = 0; step <= 60; step++) {
    const angle = (step / 60) * FULL_TURN
    const radius = 215 + 34 * Math.sin(angle * 5) + 18 * Math.cos(angle * 3)
    context.lineTo(radius * Math.cos(angle), -430 + radius * Math.sin(angle))
  }
  context.fill()
  context.save()
  context.translate(0, -430)
  context.rotate(0.35)
  context.fillStyle = '#e8bf55'
  context.beginPath()
  context.roundRect(-72, -60, 144, 144, 18)
  context.fill()
  context.fillStyle = BUTTER
  context.beginPath()
  context.roundRect(-72, -72, 144, 144, 18)
  context.fill()
  context.restore()
}

/** A page of a calendar: a pancake, the days without one, and the next pancake. */
function quietDays(context: Context, days: number): void {
  const shown = Math.min(days, 40) + 2
  const cell = 118
  const rows = Math.ceil(shown / 7)
  for (let index = 0; index < shown; index++) {
    const x = ((index % 7) - 3) * cell
    const y = -430 + (Math.floor(index / 7) - (rows - 1) / 2) * cell
    if (index === 0 || index === shown - 1) {
      discFromAbove(context, x, y, 46)
      continue
    }
    context.strokeStyle = 'rgba(56, 189, 248, 0.55)'
    context.lineWidth = 5
    context.setLineDash([12, 11])
    ellipse(context, x, y, 84, 84)
    context.stroke()
    context.setLineDash([])
  }
}

function arrow(context: Context, x: number, y: number, up: boolean, color: string): void {
  const way = up ? 1 : -1
  context.strokeStyle = color
  context.lineWidth = 22
  context.lineCap = 'round'
  context.lineJoin = 'round'
  context.beginPath()
  context.moveTo(x, y + 70 * way)
  context.lineTo(x, y - 70 * way)
  context.moveTo(x - 52, y - 18 * way)
  context.lineTo(x, y - 70 * way)
  context.lineTo(x + 52, y - 18 * way)
  context.stroke()
}

function risenAndSunk(context: Context, card: Extract<StoryCard, { kind: 'changed' }>): void {
  const isPair = card.risen !== null && card.sunk !== null
  if (card.risen) {
    const x = isPair ? -225 : 0
    for (let index = 0; index < 7; index++) {
      const at = { x: x + WOBBLE[index % 4], top: -186 - index * 46 }
      pancake(context, { ...at, width: 390, thickness: 46 })
    }
    arrow(context, x, -690, true, '#00ffcc')
  }
  if (card.sunk) {
    const x = isPair ? 225 : 0
    pancake(context, { x, top: -166, width: 390, thickness: 26 })
    arrow(context, x, -390, false, '#ff6b9d')
  }
}

function comingAround(context: Context, count: number): void {
  const shown = Math.min(count, 12)
  context.strokeStyle = 'rgba(232, 121, 249, 0.45)'
  context.lineWidth = 10
  context.lineCap = 'round'
  context.beginPath()
  context.arc(0, -430, 310, 0, FULL_TURN)
  context.stroke()
  for (let index = 0; index < shown; index++) {
    const angle = (index / shown) * FULL_TURN - Math.PI / 2
    discFromAbove(context, 310 * Math.cos(angle), -430 + 310 * Math.sin(angle), 70)
  }
  context.beginPath()
  context.arc(0, -430, 120, 0, 1.8 * Math.PI)
  context.moveTo(97, -568)
  context.lineTo(97, -501)
  context.lineTo(30, -501)
  context.strokeStyle = '#e879f9'
  context.lineWidth = 18
  context.lineJoin = 'round'
  context.stroke()
}

export function drawScene(context: Context, card: StoryCard): void {
  switch (card.kind) {
    case 'cover':
    case 'summary':
      return stack(context, card.layers, 0)
    case 'stack':
      return stack(context, card.layers, 26)
    case 'flipped':
      return flipping(context)
    case 'regular':
      return manyVisits(context, card.count)
    case 'biggest':
      return hugePancake(context)
    case 'quiet':
      return quietDays(context, card.days)
    case 'changed':
      return risenAndSunk(context, card)
    case 'steady':
      return comingAround(context, card.count)
  }
}
