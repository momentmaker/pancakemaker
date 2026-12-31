/** A place on a page, as fractions of its width and height from the top left. */
export interface Box {
  left: number
  top: number
  width: number
  height: number
}

export interface PageText {
  text: string
  box: Box
}

export interface AmountMark {
  page: number
  box: Box
}

const GROUP_SEPARATOR = "[.,\\s’']?"
const CURRENCY_BEFORE = /(?:\p{Sc}|\b[A-Z]{3})\s?$/u
const CURRENCY_AFTER = /^\s?(?:\p{Sc}|[A-Z]{3}\b)/u

type Match = 'price' | 'bare number'

/** The end of a larger number, such as 234.50 in “1 234.50”, isn't this amount. */
function continuesNumber(before: string, startsWithGroup: boolean): boolean {
  return /[\d.,]$/.test(before) || (startsWithGroup && /\d[\s’']$/.test(before))
}

function matchAmount(text: string, cents: number): Match | null {
  const whole = String(Math.floor(cents / 100))
  const decimals = `[.,]${String(cents % 100).padStart(2, '0')}`
  const grouped = whole.replace(/\B(?=(\d{3})+$)/g, GROUP_SEPARATOR)
  const ending = cents % 100 === 0 ? `(?:${decimals})?` : decimals
  let best: Match | null = null
  for (const match of text.matchAll(new RegExp(`${grouped}${ending}(?![.,]?\\d)`, 'g'))) {
    const before = text.slice(0, match.index)
    if (continuesNumber(before, whole.length % 3 === 0)) continue
    const hasCurrency =
      CURRENCY_BEFORE.test(before) || CURRENCY_AFTER.test(text.slice(match.index + match[0].length))
    if (hasCurrency || /[.,’']/.test(match[0])) return 'price'
    best = 'bare number'
  }
  return best
}

function isSameLine(a: Box, b: Box): boolean {
  const middle = (box: Box): number => box.top + box.height / 2
  return Math.abs(middle(a) - middle(b)) < Math.max(a.height, b.height) / 2
}

function isOnTotalLine(page: PageText[], box: Box): boolean {
  const line = page
    .filter((other) => isSameLine(other.box, box))
    .map(({ text }) => text)
    .join(' ')
  return /\btotal\b/i.test(line.replace(/\bsub[\s-]total\b/gi, ''))
}

/**
 * Where a receipt says this amount: on the last line with a total, or else the last time. A bare
 * number can also be a year or a suite, so it counts only beside a total, and only without a price.
 */
export function findAmount(pages: PageText[][], cents: number): AmountMark | null {
  if (cents <= 0) return null
  const places = pages.flatMap((texts, page) =>
    texts.flatMap(({ text, box }) => {
      const match = matchAmount(text, cents)
      return match ? [{ match, isTotal: isOnTotalLine(texts, box), mark: { page, box } }] : []
    }),
  )
  const prices = places.filter(({ match }) => match === 'price')
  const totals = (prices.length > 0 ? prices : places).filter(({ isTotal }) => isTotal)
  return (totals.at(-1) ?? prices.at(-1))?.mark ?? null
}
