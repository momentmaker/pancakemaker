import { addressParser, type Header } from 'postal-mime'

const CHECKED_BY = 'mx.cloudflare.net'
const ADDRESS = /^[^\s@"<>(),;:\\[\]]+@([a-z0-9-]+(?:\.[a-z0-9-]+)+)$/
const LINE_FEED = 10
const CARRIAGE_RETURN = 13

export function headerBlock(raw: Uint8Array): Uint8Array {
  for (let i = raw.indexOf(LINE_FEED); i !== -1; i = raw.indexOf(LINE_FEED, i + 1)) {
    const next = raw[i + 1] === CARRIAGE_RETURN ? i + 2 : i + 1
    if (raw[next] === LINE_FEED) return raw.subarray(0, next + 1)
  }
  return raw
}

/** Null when a quote or comment doesn't end. */
function withoutQuotesAndComments(value: string): string | null {
  let plain = ''
  let depth = 0
  let quoted = false
  for (let i = 0; i < value.length; i++) {
    const char = value[i]
    if (char === '\\' && (quoted || depth > 0)) i++
    else if (quoted) quoted = char !== '"'
    else if (char === '"' && depth === 0) quoted = true
    else if (char === '(') depth++
    else if (char === ')' && --depth < 0) return null
    else if (char !== ')' && depth === 0) plain += char
  }
  return quoted || depth > 0 ? null : plain
}

/** Only the first result counts, and only from Cloudflare: a sender can write any other. */
function passedDmarc(headers: Header[], domain: string): boolean {
  const first = headers.find((header) => header.key === 'authentication-results')
  const plain = first && withoutQuotesAndComments(first.value)
  if (!plain) return false
  const [server, ...results] = plain
    .toLowerCase()
    .split(';')
    .map((part) => part.trim())
  if (server.split(/\s/)[0] !== CHECKED_BY) return false
  const dmarc = results.filter((result) => /^dmarc\s*=/.test(result))
  if (dmarc.length !== 1 || !/^dmarc\s*=\s*pass(?:\s|$)/.test(dmarc[0])) return false
  return dmarc[0].match(/\sheader\.from\s*=\s*(\S*)/)?.[1] === domain
}

/** Mail programs may ignore a space in the name of a header, so it counts as the same header. */
const isFrom = ({ key }: Header): boolean => key.replace(/[^!-~]/g, '') === 'from'

/** The From address in lowercase, if Cloudflare says that its domain sent the email. */
export function provenSender(headers: Header[]): string | null {
  const from = headers.filter(isFrom)
  const addresses = from.flatMap((header) => addressParser(header.value))
  if (from.length !== 1 || from[0].key !== 'from' || addresses.length !== 1) return null
  const address = addresses[0].address?.toLowerCase() ?? ''
  const domain = address.match(ADDRESS)?.[1]
  return domain && passedDmarc(headers, domain) ? address : null
}
