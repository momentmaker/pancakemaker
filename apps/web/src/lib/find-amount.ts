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

/** Without decimals, a smaller number is too often a day or a quantity. */
const SMALLEST_BARE_NUMBER = 100
const GROUP_SEPARATOR = "[.,\\s’']?"

function amountPattern(cents: number): RegExp {
  const whole = Math.floor(cents / 100)
  const decimals = `[.,]${String(cents % 100).padStart(2, '0')}`
  const isBareAllowed = cents % 100 === 0 && whole >= SMALLEST_BARE_NUMBER
  const grouped = String(whole).replace(/\B(?=(\d{3})+$)/g, GROUP_SEPARATOR)
  const ending = isBareAllowed ? `(?:${decimals})?` : decimals
  return new RegExp(`(?:^|[^\\d.,])${grouped}${ending}(?![.,]?\\d)`)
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

/** Where a receipt says this amount: on the last line with a total, or else the last time. */
export function findAmount(pages: PageText[][], cents: number): AmountMark | null {
  if (cents <= 0) return null
  const pattern = amountPattern(cents)
  const places = pages.flatMap((texts, page) =>
    texts.filter(({ text }) => pattern.test(text)).map(({ box }) => ({ page, box })),
  )
  const totals = places.filter(({ page, box }) => isOnTotalLine(pages[page], box))
  return totals.at(-1) ?? places.at(-1) ?? null
}
