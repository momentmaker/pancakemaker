import type { Header } from 'postal-mime'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bindings } from '../types.js'
import type { NotSaved } from './find-receipts.js'
import { isAutomatic, replyFor, sendReply } from './reply.js'

const LARGE: NotSaved = { name: 'bill.pdf', problem: 'too_large' }

const textOf = (html: string | undefined): string[] =>
  (html ?? '')
    .split(/<[^>]*>/)
    .map((text) => text.trim())
    .filter(Boolean)

const replyText = (...args: Parameters<typeof replyFor>): string[] => {
  const reply = replyFor(...args)
  return reply ? [reply.subject, ...textOf(reply.html)] : []
}

describe('the reply', () => {
  it('isn’t needed when everything was saved', () => {
    expect(replyFor('Your order', { saved: 2, notSaved: [] })).toBeNull()
  })

  it('says that nothing was found', () => {
    expect(replyText('Your order', { saved: 0, notSaved: [] })).toEqual([
      'No receipt found',
      'About “Your order”',
      'We found no PDF, picture or text in this email, so nothing was saved.',
    ])
  })

  it('says that nothing was saved', () => {
    expect(replyText(null, { saved: 0, notSaved: [LARGE] })).toEqual([
      'Your receipts weren’t saved',
      'These weren’t saved:',
      'bill.pdf is larger than 5 MB',
    ])
  })

  it.each([
    [1, '1 is in Receipts to review. These weren’t saved:'],
    [2, '2 are in Receipts to review. These weren’t saved:'],
  ])('says that %i were saved and which weren’t', (saved, text) => {
    expect(replyText(null, { saved, notSaved: [LARGE] })).toEqual([
      'Some receipts weren’t saved',
      text,
      'bill.pdf is larger than 5 MB',
    ])
  })

  it('says that the daily limit is reached', () => {
    expect(replyText('Your order', 'over_limit')).toEqual([
      'Your receipts weren’t saved',
      'About “Your order”',
      'You can send 50 emails in 24 hours. This one and any others until tomorrow aren’t saved, so please send them again then.',
    ])
  })

  it.each([
    ['too_large', 'is larger than 5 MB'],
    ['unreadable', 'can’t be read. Use a PDF, JPEG, PNG, WebP or HEIC file'],
    ['too_many', 'is more than the 20 receipts one email can have'],
    ['storage_full', 'doesn’t fit, because your receipt storage is full'],
  ] as const)('explains %s', (problem, text) => {
    expect(replyText(null, { saved: 0, notSaved: [{ name: 'a.pdf', problem }] })).toContain(
      `a.pdf ${text}`,
    )
  })

  it('shows HTML in names and subjects as text', () => {
    const notSaved = [{ ...LARGE, name: '<img src=x>.pdf' }]

    expect(replyFor('<b>x</b>', { saved: 0, notSaved })?.html).not.toMatch(/<img|<b>x/)
  })
})

describe('an automatic email', () => {
  const automatic = (name: string, value: string, sender = 'a@example.com'): boolean =>
    isAutomatic([{ key: name.toLowerCase(), originalKey: name, value } as Header], sender)

  it.each([
    ['Auto-Submitted', 'auto-replied'],
    ['Auto-Submitted', 'Auto-Generated; x=no'],
    ['Precedence', 'bulk'],
    ['Precedence', 'Junk'],
    ['Precedence', 'list'],
    ['Precedence', 'auto_reply'],
  ])('has %s: %s', (name, value) => {
    expect(automatic(name, value)).toBe(true)
  })

  it('has no sender to answer', () => {
    expect(automatic('Subject', 'x', '')).toBe(true)
  })

  it.each([
    ['Auto-Submitted', 'no'],
    ['Auto-Submitted', 'No (a person)'],
    ['Precedence', 'first-class'],
    ['Subject', 'bulk'],
  ])('isn’t one with %s: %s', (name, value) => {
    expect(automatic(name, value)).toBe(false)
  })
})

describe('sendReply', () => {
  const REPLY = { subject: 'No receipt found', html: '<p>x</p>' }
  const ENV = { RESEND_API_KEY: 'key', EMAIL_FROM: 'noreply@example.com' } as Bindings
  const answerWith = (status: number): ReturnType<typeof vi.fn> => {
    const fetching = vi.fn(async (_url: string, _init: RequestInit) =>
      Response.json({ id: '1' }, { status }),
    )
    vi.stubGlobal('fetch', fetching)
    return fetching
  }
  let log: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    log = vi.spyOn(console, 'error').mockImplementation(() => {})
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('writes from the address of the sign-in codes', async () => {
    const fetching = answerWith(200)
    await sendReply(ENV, 'a@example.com', REPLY)

    expect(JSON.parse(fetching.mock.calls[0][1].body)).toEqual({
      from: 'noreply@example.com',
      to: 'a@example.com',
      ...REPLY,
    })
  })

  it('goes on after an error, and logs only its name', async () => {
    answerWith(500)
    await sendReply(ENV, 'a@example.com', REPLY)

    expect(log.mock.calls).toEqual([['Inbox: the reply wasn’t sent', { error: 'Error' }]])
  })

  it.each(['RESEND_API_KEY', 'EMAIL_FROM'])('sends nothing without %s', async (name) => {
    const fetching = answerWith(200)
    await sendReply({ ...ENV, [name]: undefined }, 'a@example.com', REPLY)

    expect([fetching.mock.calls, log.mock.calls]).toEqual([
      [],
      [['Inbox: the reply wasn’t sent', { error: 'not_set_up' }]],
    ])
  })
})
