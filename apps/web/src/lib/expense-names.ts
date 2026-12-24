const COMPANY_ENDINGS = new Set(
  'ag bv co company corp corporation gmbh inc incorporated kk limited llc ltd plc pty sa sarl sl srl'.split(
    ' ',
  ),
)

const ACCENTS = /[\u0300-\u036f]/g
const BETWEEN_WORDS = /[^\p{L}\p{N}\p{M}]+/u
const SYMBOLS = /[\p{S}\p{Extended_Pictographic}]/u
const DASH = /\s+[-–—]\s+/

/**
 * The letters and digits of a name, without accents, capitals and company endings. A name of only
 * emoji or other symbols is its own key.
 */
export function nameKey(description: string | null): string {
  const words = (description ?? '')
    .normalize('NFKD')
    .replace(ACCENTS, '')
    .normalize('NFC')
    .toLowerCase()
    .split(BETWEEN_WORDS)
    .filter(Boolean)
  if (words.length === 0) return description && SYMBOLS.test(description) ? description.trim() : ''
  while (words.length > 1 && COMPANY_ENDINGS.has(words.at(-1)!)) words.pop()
  return words.join('')
}

/** The keys that only one of the years has, each with those of the parts around its dash. */
function onlyIn(names: string[], other: string[]): Map<string, Set<string>> {
  const otherKeys = new Set(other.map(nameKey))
  const alone = new Map<string, Set<string>>()
  for (const name of names) {
    const key = nameKey(name)
    if (key === '' || otherKeys.has(key)) continue
    const parts = name.split(DASH).map(nameKey)
    const sides = parts.length > 1 ? parts.filter(Boolean) : []
    alone.set(key, new Set([...(alone.get(key) ?? []), ...sides]))
  }
  return alone
}

/** The group of each name. Names of the two years in one group are for the same thing. */
export function matchNames(earlier: string[], later: string[]): Map<string, string> {
  const [onlyEarlier, onlyLater] = [onlyIn(earlier, later), onlyIn(later, earlier)]
  const fitting = new Map<string, string[]>()
  for (const [one, sidesOfOne] of onlyEarlier) {
    for (const [other, sidesOfOther] of onlyLater) {
      if (!sidesOfOne.has(other) && !sidesOfOther.has(one)) continue
      fitting.set(one, [...(fitting.get(one) ?? []), other])
      fitting.set(other, [...(fitting.get(other) ?? []), one])
    }
  }
  const groupOf = (key: string): string => {
    const [match, ...others] = fitting.get(key) ?? []
    if (!match || others.length > 0 || fitting.get(match)!.length > 1) return key
    return onlyLater.has(key) ? key : match
  }
  return new Map([...earlier, ...later].map((name) => [name, groupOf(nameKey(name))]))
}
