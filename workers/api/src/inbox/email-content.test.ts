import PostalMime, { type Email } from 'postal-mime'
import { describe, expect, it } from 'vitest'
import {
  emailFiles,
  emailId,
  fileHash,
  mentionedContentIds,
  replaceContentIds,
  subjectText,
} from './email-content.js'
import {
  attached,
  group,
  html,
  inline,
  plain,
  PROVEN,
  rawEmail,
  type TestPart,
} from './test-emails.js'
import { testPdf, testPicture } from './test-media.js'

const FROM = 'From: A <a@example.com>'
const JPEG = testPicture('jpeg')
const HEIC = testPicture('heic')
const PDF = testPdf()

const parse = (content: TestPart, ...headers: string[]): Promise<Email> =>
  PostalMime.parse(rawEmail([FROM, ...headers], content))

const filesOf = async (content: TestPart): Promise<string[]> =>
  emailFiles(await parse(content)).files.map(({ kind, name }) => `${kind}: ${name}`)

const layoutOf = async (content: TestPart): Promise<string[]> =>
  emailFiles(await parse(content)).layout.map(
    ({ name, contentId, type }) => `${name}: ${type}: ${contentId}`,
  )

describe('the files of an email', () => {
  it('has the PDF of a forwarded email', async () => {
    const email = await parse(
      group('mixed', plain('See the bill'), attached('bill.pdf', 'application/pdf', PDF)),
    )

    expect(emailFiles(email).files).toEqual([{ name: 'bill.pdf', kind: 'pdf', bytes: PDF }])
  })

  it('has every photo that an iPhone puts between the text', async () => {
    const photos = [1, 2, 3].map((n) => inline(`IMG_${n}.jpeg`, 'image/jpeg', JPEG))
    const rich = group('mixed', html('<body dir="auto"></body>'), ...photos, html('Sent from A'))

    expect(await filesOf(group('alternative', plain('Sent from A'), rich))).toEqual([
      'picture: IMG_1.jpeg',
      'picture: IMG_2.jpeg',
      'picture: IMG_3.jpeg',
    ])
  })

  it('has a PDF that is the whole email', async () => {
    expect(await filesOf(attached('bill.pdf', 'application/pdf', PDF))).toEqual(['pdf: bill.pdf'])
  })

  it.each([
    ['a PDF', PDF, 'pdf'],
    ['a JPEG', JPEG, 'picture'],
    ['a PNG', testPicture('png'), 'picture'],
    ['a WebP', testPicture('webp'), 'picture'],
    ['a HEIC', HEIC, 'picture'],
  ])('finds %s by its content, not its type or name', async (_, bytes, kind) => {
    expect(await filesOf(attached('bill', 'application/octet-stream', bytes))).toEqual([
      `${kind}: bill`,
    ])
  })

  it('gives a file without a name one', async () => {
    const nameless = { headers: ['Content-Type: application/pdf'], body: PDF }

    expect(await filesOf(group('mixed', plain('Hi'), nameless))).toEqual([
      'pdf: A file without a name',
    ])
  })

  it.each([
    ['text with the name of a PDF', 'scan.pdf', 'application/octet-stream', plain('Hi').body],
    ['an empty PDF', 'scan.pdf', 'application/pdf', ''],
    ['a file with the type of a PDF', 'scan', 'application/pdf', 'x'],
    ['a file with the name of a photo', 'IMG_1.HEIC', 'application/octet-stream', 'x'],
    ['a file with the type of a photo', 'photo', 'image/jpeg', 'x'],
  ])('reports %s as unreadable', async (_, name, type, content) => {
    const bytes = new TextEncoder().encode(String(content))

    expect(await filesOf(group('mixed', plain('Hi'), attached(name, type, bytes)))).toEqual([
      `unreadable: ${name}`,
    ])
  })

  it.each([
    ['a calendar entry', 'invite.ics', 'text/calendar', new TextEncoder().encode('BEGIN:VEVENT')],
    ['a Word file', 'terms.docx', 'application/msword', new Uint8Array([0x50, 0x4b, 3, 4])],
    ['an attached email', 'mail.eml', 'message/rfc822', new TextEncoder().encode('Subject: x')],
    ['an animation', 'logo.gif', 'image/gif', testPicture('gif')],
  ])('leaves out %s', async (_, name, type, bytes) => {
    expect(await filesOf(group('mixed', plain('Hi'), attached(name, type, bytes)))).toEqual([])
  })
})

describe('the pictures of the layout', () => {
  const logo = (id: string, type: 'jpeg' | 'gif' | 'heic' = 'jpeg'): TestPart =>
    inline(`${id}.${type}`, `image/${type}`, testPicture(type), `Content-ID: <${id}@x>`)

  const two = group(
    'related',
    html(`<img src="cid:one@x"><p>Total 5.00</p><img src='cid:two%40x'>`),
    logo('one'),
    logo('two', 'gif'),
  )

  it('are the ones that the HTML shows', async () => {
    expect(await layoutOf(two)).toEqual([
      'one.jpeg: image/jpeg: one@x',
      'two.gif: image/gif: two@x',
    ])
  })

  it('aren’t files', async () => {
    expect(await filesOf(two)).toEqual([])
  })

  it('leave a picture in the same group as a file if the HTML doesn’t show it', async () => {
    const content = group('related', html('<img src="cid:one@x">'), logo('one'), logo('two'))

    expect(await filesOf(content)).toEqual(['picture: two.jpeg'])
  })

  it('never have a HEIC photo, because the PDF can’t show it', async () => {
    const content = group('related', html('<img src="cid:one@x">'), logo('one', 'heic'))

    expect([await filesOf(content), await layoutOf(content)]).toEqual([['picture: one.heic'], []])
  })
})

describe('the content IDs in HTML', () => {
  it('are found with every kind of quote, and decoded', () => {
    const text = `<img src="cid:a@x"><img src='CID:b%40x'><p style="background:url(cid:c@x)">`

    expect(mentionedContentIds(text)).toEqual(new Set(['a@x', 'b@x', 'c@x']))
  })

  it('stay as they are if they can’t be decoded', () => {
    expect(mentionedContentIds('<img src="cid:50%@x">')).toEqual(new Set(['50%@x']))
  })

  it('are replaced where there is a picture for them', () => {
    const replaced = replaceContentIds('<img src="cid:a%40x"><img src="cid:b@x">', (id) =>
      id === 'a@x' ? 'data:$&' : undefined,
    )

    expect(replaced).toBe('<img src="data:$&"><img src="cid:b@x">')
  })
})

describe('the description from a subject', () => {
  it.each([
    ['Fwd: Re: FW: Your receipt', 'Your receipt'],
    ['fwd:Your receipt', 'Your receipt'],
    ['  Your\r\n  receipt\t ', 'Your receipt'],
    ['Refund: June', 'Refund: June'],
    ['Receipt re: June', 'Receipt re: June'],
    ['Fwd:', null],
    ['', null],
    [undefined, null],
  ])('of %j is %j', (subject, expected) => {
    expect(subjectText(subject)).toBe(expected)
  })

  it('has at most 200 whole characters', () => {
    expect(subjectText('🧾'.repeat(300))).toBe('🧾'.repeat(200))
  })

  it('can come in an old Japanese encoding', async () => {
    const email = await parse(plain('Hi'), 'Subject: Fwd: =?ISO-2022-JP?B?GyRCTk48fT1xGyhC?=')

    expect(subjectText(email.subject)).toBe('領収書')
  })
})

describe('the ID of an email', () => {
  const HEADERS = [
    'Message-ID: <1@example.com>',
    'Date: Thu, 24 Dec 2026 10:00:00 +0000',
    'Subject: Your receipt',
  ]
  const content = (total = '5.00'): TestPart =>
    group('mixed', html('<p>Hi</p>'), attached('a.pdf', 'application/pdf', testPdf(total)))
  const idOf = async (headers = HEADERS, part = content(), userId = 'user-1'): Promise<string> =>
    emailId(userId, await parse(part, ...headers))

  it('is the same when the email comes a second time on another way', async () => {
    const again = await idOf(['Received: from b.example.com', PROVEN, ...HEADERS])

    expect(again).toBe(await idOf())
  })

  it.each([
    ['account', () => idOf(HEADERS, content(), 'user-2')],
    ['date', () => idOf([HEADERS[0], 'Date: Thu, 24 Dec 2026 10:00:01 +0000', HEADERS[2]])],
    ['Message-ID', () => idOf(['Message-ID: <2@example.com>', ...HEADERS.slice(1)])],
    ['subject', () => idOf([...HEADERS.slice(0, 2), 'Subject: Another receipt'])],
    ['file', () => idOf(HEADERS, content('5.01'))],
    ['text', () => idOf(HEADERS, html('<p>Hello</p>'))],
  ])('is different for another %s', async (_, other) => {
    expect(await other()).not.toBe(await idOf())
  })
})

describe('fileHash', () => {
  it('is the SHA-256 of the bytes', async () => {
    expect(await fileHash(new TextEncoder().encode('abc'))).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    )
  })
})
