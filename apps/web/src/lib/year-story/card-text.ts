import { formatCurrency, formatSpendingChange } from '@pancakemaker/ledger/format'
import { formatMonth } from '@pancakemaker/ledger/month'
import { reportMonthName } from '../reports'
import { wrapText } from '../wrap-text'
import type { StoryCard, StoryChange } from './cards'

export interface CardView {
  amounts: boolean
  /** The names of expenses. Those of categories always show. */
  names: boolean
  /** "You" on the page, and "me" in a picture that the person shares. */
  voice: 'you' | 'me'
  /** The home currency. */
  currency: string
}

export interface CardText {
  title: string
  lines: string[]
}

function longDay(date: string): string {
  return `${reportMonthName(date.slice(0, 7))} ${Number(date.slice(8))}`
}

const LONGEST_NAME = 40

// An amount can follow a name, and has to fit on the card with it.
function short(name: string): string {
  return wrapText(name, ({ length }) => length <= LONGEST_NAME, 1)[0] ?? ''
}

const WITHOUT_RATE = 'Without amounts that have no exchange rate'

function inThousands(count: number): string {
  return count.toLocaleString('en-US')
}

function beforeLine(before: Extract<StoryCard, { kind: 'flipped' }>['before']): string[] {
  if (!before) return []
  const { year, count, through } = before
  const when = through ? `By ${longDay(through)}, ${year},` : `In ${year}`
  return [`${when} it was ${inThousands(count)}.`]
}

/** What a card says. The picture and a screen reader both get it from here. */
export function cardText(card: StoryCard, view: CardView): CardText {
  const { amounts, names, voice, currency } = view
  const [who, whose] = voice === 'you' ? ['You', 'Your'] : ['I', 'My']
  const only = (isShown: boolean, line: string): string[] => (isShown && line ? [line] : [])
  const changeLine = (change: StoryChange | null, verb: string): string[] => {
    if (!change) return []
    const by = amounts ? `: ${formatSpendingChange(change.difference, currency)}` : ''
    return [`${short(change.name)} ${verb} the most${by}`]
  }

  switch (card.kind) {
    case 'cover':
      return {
        title: `${card.year} in pancakes`,
        lines: [
          card.through ? `So far, up to ${longDay(card.through)}` : 'A whole year on the griddle',
        ],
      }
    case 'flipped':
      return {
        title: `${who} flipped ${inThousands(card.count)} pancakes`,
        lines: [
          `${reportMonthName(card.busiest.month)} was the busiest, with ${inThousands(card.busiest.count)}.`,
          ...beforeLine(card.before),
        ],
      }
    case 'stack':
      return {
        title: `${whose} stack`,
        lines: card.layers
          .map(({ name, amount }) =>
            amounts ? `${short(name)} ${formatCurrency(amount, currency)}` : short(name),
          )
          .concat(only(card.withoutRate, WITHOUT_RATE)),
      }
    case 'regular':
      return {
        title: `${whose} regular`,
        lines: names
          ? [short(card.name), `It came back ${inThousands(card.count)} times.`]
          : [`One name came back ${inThousands(card.count)} times.`],
      }
    case 'biggest':
      return {
        title: `${whose} biggest pancake`,
        lines: [
          ...only(names, short(card.name)),
          ...only(amounts, formatCurrency(card.amount, card.currency)),
          `It landed in ${reportMonthName(card.month)}, in ${short(card.category)}.`,
          ...only(card.withoutRate, WITHOUT_RATE),
        ],
      }
    case 'quiet':
      return {
        title: 'The quiet griddle',
        lines: [
          `${card.days} days without a single pancake`,
          card.from === card.to
            ? `That was in ${reportMonthName(card.from)}.`
            : `That was from ${reportMonthName(card.from)} to ${reportMonthName(card.to)}.`,
        ],
      }
    case 'changed':
      return {
        title: 'Risen and sunk',
        lines: [
          ...changeLine(card.risen, 'rose'),
          ...changeLine(card.sunk, 'sank'),
          `Compared with ${card.year}${card.through ? `, up to ${longDay(card.through)}` : ''}`,
          ...only(card.withoutRate, WITHOUT_RATE),
        ],
      }
    case 'steady': {
      const since = `since ${formatMonth(card.oldest.since.slice(0, 7))}`
      return {
        title: 'The steady batter',
        lines: [
          card.count === 1
            ? '1 charge keeps coming back.'
            : `${card.count} charges keep coming back.`,
          names
            ? `The oldest is ${short(card.oldest.name)}, ${since}.`
            : `The oldest one ${since}.`,
        ],
      }
    }
    case 'summary':
      return {
        title: `${card.year} in pancakes`,
        lines: [
          `${inThousands(card.count)} pancakes`,
          ...only(
            amounts && card.total !== null,
            `${formatCurrency(card.total ?? 0, currency)} in all`,
          ),
          `Busiest month: ${reportMonthName(card.busiest)}`,
          ...only(card.layers.length > 1, `Thickest layer: ${short(card.layers[0]?.name ?? '')}`),
          ...only(card.regular !== null, `The regular: ${inThousands(card.regular ?? 0)} times`),
          ...only(card.quietDays !== null, `Quietest stretch: ${card.quietDays} days`),
          ...only(card.withoutRate && (amounts || card.layers.length > 1), WITHOUT_RATE),
        ],
      }
  }
}

/** Whether the names of categories are in it, which no setting hides. */
export function hasCategories(card: StoryCard): boolean {
  if (card.kind === 'summary') return card.layers.length > 1
  return card.kind === 'stack' || card.kind === 'biggest' || card.kind === 'changed'
}
