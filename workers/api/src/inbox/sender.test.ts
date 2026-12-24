import PostalMime from 'postal-mime'
import { describe, expect, it } from 'vitest'
import { headerBlock, provenSender } from './sender.js'
import { PROVEN, rawEmail } from './test-emails.js'

const FROM = 'From: A <a@example.com>'
const SENDER = 'a@example.com'
const PASS = 'dmarc=pass header.from=example.com'

const senderOf = async (...headers: string[]): Promise<string | null> =>
  provenSender((await PostalMime.parse(rawEmail(headers))).headers)

const result = (text: string): string => `Authentication-Results: ${text}`

describe('a proven sender', () => {
  it.each([
    ['the usual header', [PROVEN, FROM]],
    ['capital letters', [PROVEN, 'From: A <A@Example.COM>']],
    ['a bare address', [PROVEN, 'From: a@example.com']],
    ['a folded result', [PROVEN.replaceAll('; ', ';\r\n\t'), FROM]],
    ['a folded From', [PROVEN, 'From: A\r\n <a@example.com>']],
    ['a comma in the name', [PROVEN, 'From: "Doe, A" <a@example.com>']],
    ['a version after the server', [PROVEN.replace('net;', 'net 1;'), FROM]],
    ['a forged result under the real one', [PROVEN, result('mx.cloudflare.net; dmarc=fail'), FROM]],
  ])('is found with %s', async (_, headers) => {
    expect(await senderOf(...headers)).toBe(SENDER)
  })

  it('keeps every character of the address', async () => {
    expect(await senderOf(PROVEN, "From: O'Brien <o'brien+x@example.com>")).toBe(
      "o'brien+x@example.com",
    )
  })
})

describe('an email whose sender isn’t proven', () => {
  it.each([
    ['the check failed', [PROVEN.replace('dmarc=pass', 'dmarc=fail'), FROM]],
    ['the domain has no policy', [PROVEN.replace('dmarc=pass', 'dmarc=none'), FROM]],
    ['the result is an unknown word', [PROVEN.replace('dmarc=pass', 'dmarc=passed'), FROM]],
    ['there is no result', [FROM]],
    ['only other checks passed', [result('mx.cloudflare.net; spf=pass; dkim=pass'), FROM]],
    [
      'the first header says fail and the second pass',
      [PROVEN.replace('dmarc=pass', 'dmarc=fail'), PROVEN, FROM],
    ],
    ['another server says pass', [PROVEN.replace('mx.cloudflare.net', 'mx.example.net'), FROM]],
    [
      'the server only looks like Cloudflare’s',
      [PROVEN.replace('mx.cloudflare.net', 'mx.cloudflare.net.example.com'), FROM],
    ],
    [
      'the pass is in a comment',
      [result('mx.cloudflare.net; dmarc=fail (; dmarc=pass header.from=example.com)'), FROM],
    ],
    [
      'the pass is in a quoted text',
      [result(`mx.cloudflare.net; spf=fail smtp.mailfrom="x; ${PASS}; "@example.net`), FROM],
    ],
    ['a quote doesn’t end', [result(`mx.cloudflare.net; spf=fail x="; ${PASS}`), FROM]],
    ['a comment doesn’t end', [result(`mx.cloudflare.net; ${PASS} (x`), FROM]],
    ['a comment ends too often', [result(`mx.cloudflare.net; x) ; ${PASS}`), FROM]],
    ['there are two results', [`${PROVEN}; dmarc=fail header.from=example.com`, FROM]],
    [
      'the result is for another domain',
      [PROVEN.replace('header.from=example.com', 'header.from=other.com'), FROM],
    ],
    [
      'the result is for no domain',
      [PROVEN.replace('header.from=example.com', 'header.from='), FROM],
    ],
    ['the result names no domain', [PROVEN.replace(' header.from=example.com', ''), FROM]],
    ['there are two From headers', [PROVEN, FROM, 'From: b@example.com']],
    ['another From header has a space after its name', [PROVEN, 'From : b@example.com', FROM]],
    ['the only From header has a space after its name', [PROVEN, 'From : a@example.com']],
    ['From has two addresses', [PROVEN, 'From: a@example.com, b@example.com']],
    ['From is a group', [PROVEN, 'From: Team: a@example.com;']],
    ['there is no From', [PROVEN]],
    ['From has no domain', [PROVEN, 'From: a@']],
  ])('is refused when %s', async (_, headers) => {
    expect(await senderOf(...headers)).toBeNull()
  })

  it.each(['"a@example.com" <b@example.com>', '=?utf-8?q?a=40example.com?= <b@example.com>'])(
    'can’t pass for the address in its name: %s',
    async (from) => {
      expect(await senderOf(PROVEN, `From: ${from}`)).toBe('b@example.com')
    },
  )
})

describe('headerBlock', () => {
  const block = (text: string): string =>
    new TextDecoder().decode(headerBlock(new TextEncoder().encode(text)))

  it.each([
    ['A: 1\r\nB: 2\r\n\r\nbody\r\n\r\nmore', 'A: 1\r\nB: 2\r\n\r\n'],
    ['A: 1\nB: 2\n\nbody\n\nmore', 'A: 1\nB: 2\n\n'],
    ['A: 1\r\nB: 2', 'A: 1\r\nB: 2'],
    ['', ''],
  ])('stops at the first empty line of %j', (text, expected) => {
    expect(block(text)).toBe(expected)
  })
})
