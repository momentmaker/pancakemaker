import { SUPPORTED_CURRENCIES } from '@pancakemaker/shared'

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

// A number grouped with spaces comes first, so that “1 234.50” isn't read as 1 and 234.50.
const NUMBERS = /\d{1,3}(?:\s\d{3})+(?:[.,]\d{2})?(?![.,’']?\d)|\d+(?:[.,’']\d+)*/g
const PLAIN = /^(\d+)(?:[.,](\d{2}))?$/
const GROUPED = /^(\d{1,3}(?:([.,’'\s])\d{3})(?:\2\d{3})*)(?:[.,](\d{2}))?$/

const CURRENCY_WORDS = [...SUPPORTED_CURRENCIES, 'kr', 'zł', 'Kč', 'Ft', 'Rs'].join('|')
const CURRENCY_BEFORE = new RegExp(`(?:\\p{Sc}|(${CURRENCY_WORDS})\\.?)\\s*$`, 'u')
// One that is followed by a number belongs to that number.
const CURRENCY_AFTER = new RegExp(
  `^\\s*(?:\\p{Sc}|[円元]|(?:${CURRENCY_WORDS})(?!\\p{L}))\\.?(?!\\s*\\d)`,
  'u',
)

interface FoundNumber {
  cents: number
  /** Written like money: with decimals, or with its thousands apart. */
  isPrice: boolean
}

function readNumber(token: string): FoundNumber | null {
  const plain = PLAIN.exec(token)
  if (plain) {
    const [, whole, decimals] = plain
    return { cents: Number(whole + (decimals ?? '00')), isPrice: decimals !== undefined }
  }
  const grouped = GROUPED.exec(token)
  if (!grouped) return null
  const [, whole, separator, decimals] = grouped
  return {
    cents: Number(whole.replace(/\D/g, '') + (decimals ?? '00')),
    isPrice: decimals !== undefined || /\S/.test(separator),
  }
}

function hasCurrencyBefore(before: string): boolean {
  const match = CURRENCY_BEFORE.exec(before)
  if (!match) return false
  const lead = before.slice(0, match.index)
  const isEndOfWord = match[1] !== undefined && /\p{L}$/u.test(lead)
  return !isEndOfWord && !/\d\s*$/.test(lead)
}

function isSameLine(a: Box, b: Box): boolean {
  const middle = (box: Box): number => box.top + box.height / 2
  return Math.abs(middle(a) - middle(b)) < Math.max(a.height, b.height) / 2
}

interface Line {
  before: string
  after: string
}

/** What the line of this text says before and after it. */
function lineAround(page: PageText[], { box }: PageText): Line {
  const others = page
    .filter((other) => other.box !== box && isSameLine(other.box, box))
    .sort((a, b) => a.box.left - b.box.left)
  const join = (texts: PageText[]): string => texts.map(({ text }) => text).join(' ')
  return {
    before: join(others.filter((other) => other.box.left < box.left)),
    after: join(others.filter((other) => other.box.left >= box.left)),
  }
}

function isMoney(match: RegExpExecArray, line: Line): boolean {
  const [token] = match
  const before = `${line.before} ${match.input.slice(0, match.index)}`
  const after = `${match.input.slice(match.index + token.length)} ${line.after}`
  if (/^\s*%/.test(after)) return false
  return readNumber(token)!.isPrice || hasCurrencyBefore(before) || CURRENCY_AFTER.test(after)
}

const isTotal = (text: string): boolean =>
  /\btotal\b/i.test(text.replace(/\bsub[\s-]total\b/gi, ''))

/**
 * Where a receipt says this amount: on the last line with a total, or else the last time. A number
 * that could also be a date, a quantity or an address is left out, because a mark on the wrong
 * place seems to confirm the amount.
 */
export function findAmount(pages: PageText[][], cents: number): AmountMark | null {
  if (cents <= 0) return null
  const places = pages.flatMap((texts, page) =>
    texts.flatMap((item) => {
      const matches = [...item.text.matchAll(NUMBERS)].filter(
        ([token]) => readNumber(token)?.cents === cents,
      )
      if (matches.length === 0) return []
      const line = lineAround(texts, item)
      if (!matches.some((match) => isMoney(match, line))) return []
      const wholeLine = [line.before, item.text, line.after].join(' ')
      return [{ isTotal: isTotal(wholeLine), mark: { page, box: item.box } }]
    }),
  )
  return (places.filter((place) => place.isTotal).at(-1) ?? places.at(-1))?.mark ?? null
}
