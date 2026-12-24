import PostalMime from 'postal-mime'
import { beforeEach, describe, expect, it } from 'vitest'
import { MAX_RECEIPT_BYTES } from '@pancakemaker/shared'
import { findReceipts, type Found } from './find-receipts.js'
import { attached, group, html, inline, plain, rawEmail, type TestPart } from './test-emails.js'
import { createTestInbox, type TestInbox } from './test-inbox.js'
import { testPdf, testPicture } from './test-media.js'

const NOW = new Date('2026-12-24T10:00:00Z')
const HEADERS = [
  'From: A <a@example.com>',
  'Date: Thu, 24 Dec 2026 10:00:00 +0100',
  'Subject: Fwd: Your receipt',
]
const NOTHING: TestPart = { headers: [], body: '' }

let inbox: TestInbox

beforeEach(() => {
  inbox = createTestInbox()
})

const find = async (content: TestPart, id = 'email-1'): Promise<Found> =>
  findReceipts(
    inbox.env,
    { id, userId: 'user-1', email: await PostalMime.parse(rawEmail(HEADERS, content)) },
    NOW,
  )

const namesIn = async (content: TestPart): Promise<string[]> =>
  (await find(content)).receipts.map(({ name, contentType }) => `${name}: ${contentType}`)

const photo = (n: number): TestPart =>
  attached(`IMG_${n}.heic`, 'image/heic', testPicture('heic', { width: 1000 + n }))

const logo = attached('logo.png', 'image/png', testPicture('png', { width: 200, height: 60 }))

const pdfOf = (size: number): Uint8Array => {
  const bytes = new Uint8Array(size)
  bytes.set(testPdf())
  return bytes
}

describe('the receipts in an email', () => {
  it('are its PDFs, unchanged', async () => {
    const { receipts } = await find(
      group('mixed', plain('Hi'), attached('bill.pdf', 'application/pdf', testPdf('Total 9'))),
    )

    expect(receipts.map(({ bytes }) => new TextDecoder().decode(bytes))).toEqual([
      '%PDF-1.7\nTotal 9',
    ])
  })

  it('are its photos, as JPEG', async () => {
    expect(await namesIn(group('mixed', plain('Hi'), photo(1), photo(2), photo(3)))).toEqual([
      'IMG_1.heic: image/jpeg',
      'IMG_2.heic: image/jpeg',
      'IMG_3.heic: image/jpeg',
    ])
  })

  it('aren’t its other files', async () => {
    const word = attached('terms.docx', 'application/msword', new Uint8Array([0x50, 0x4b, 3, 4]))

    expect(await namesIn(group('mixed', plain('Hi'), photo(1), word))).toEqual([
      'IMG_1.heic: image/jpeg',
    ])
  })

  it('aren’t the logo of a signature', async () => {
    expect(await namesIn(group('mixed', plain('Hi'), photo(1), logo))).toEqual([
      'IMG_1.heic: image/jpeg',
    ])
  })

  it('count once if the same file is there twice', async () => {
    expect(await namesIn(group('mixed', plain('Hi'), photo(1), photo(1)))).toHaveLength(1)
  })

  it('have the same IDs on every try, and others in another email', async () => {
    const idsOf = async (id: string): Promise<string[]> =>
      (await find(group('mixed', photo(1), photo(2)), id)).receipts.map((receipt) => receipt.id)
    const [first, again, other] = [await idsOf('a'), await idsOf('a'), await idsOf('b')]

    expect([again, new Set([...first, ...other]).size]).toEqual([first, 4])
  })
})

describe('the pictures in the text of an email', () => {
  const LOGO = { width: 512, height: 512 }
  const BANNER = { width: 1200, height: 300 }

  const shown = (name: string, picture: Uint8Array): TestPart =>
    inline(name, 'image/any', picture, `Content-ID: <${name}@x>`)

  /** An email with this text, and the pictures in it. */
  const withText = (text: string, ...pictures: [string, Uint8Array][]): TestPart =>
    group(
      'related',
      html(text + pictures.map(([name]) => `<img src="cid:${name}@x" alt="${name}">`).join('')),
      ...pictures.map(([name, picture]) => shown(name, picture)),
    )

  const photoOf = (width: number): Uint8Array => testPicture('jpeg', { width })

  it('are receipts when they’re as large as photos', async () => {
    const content = withText(
      'Sent from my iPhone',
      ['1.jpeg', photoOf(1001)],
      ['2.jpeg', photoOf(1002)],
    )

    expect(await namesIn(content)).toEqual(['1.jpeg: image/jpeg', '2.jpeg: image/jpeg'])
  })

  it('are receipts next to a PDF', async () => {
    const pdf = attached('bill.pdf', 'application/pdf', testPdf())
    const content = group(
      'mixed',
      withText('Two bills', ['screenshot.png', testPicture('png')]),
      pdf,
    )

    expect(await namesIn(content)).toEqual([
      'bill.pdf: application/pdf',
      'screenshot.png: image/jpeg',
    ])
  })

  it('are receipts next to a HEIC photo', async () => {
    const content = withText('', ['1.heic', testPicture('heic')], ['2.jpeg', photoOf(1002)])

    expect(await namesIn(content)).toEqual(['1.heic: image/jpeg', '2.jpeg: image/jpeg'])
  })

  it('count once if they’re attached too', async () => {
    const again = attached('1.jpeg', 'image/jpeg', photoOf(1001))

    expect(await namesIn(group('mixed', withText('', ['1.jpeg', photoOf(1001)]), again))).toEqual([
      '1.jpeg: image/jpeg',
    ])
  })

  it('aren’t receipts when they’re logos, banners or animations', async () => {
    const pdf = attached('bill.pdf', 'application/pdf', testPdf())
    const layout = withText(
      'Your bill',
      ['logo.png', testPicture('png', LOGO)],
      ['banner.jpeg', testPicture('jpeg', BANNER)],
      ['fun.gif', testPicture('gif')],
    )

    expect(await find(group('mixed', layout, pdf))).toMatchObject({
      receipts: [{ name: 'bill.pdf' }],
      notSaved: [],
    })
  })

  it('leave the email a receipt too if its text has a number', async () => {
    const content = withText('Total 95.00', ['hotel.jpeg', testPicture('jpeg')])

    expect(await namesIn(content)).toEqual([
      'hotel.jpeg: image/jpeg',
      'The email itself: application/pdf',
    ])
  })

  it('aren’t in the PDF of the email as well', async () => {
    await find(withText('Total 95.00', ['hotel.jpeg', testPicture('jpeg')]))

    expect(inbox.browser.prints[0]).toMatchObject({
      html: expect.not.stringContaining('data:image'),
    })
  })

  it('are named when there are more than 20 receipts', async () => {
    const photos = Array.from({ length: 20 }, (_, i) => photo(i))
    const content = group('mixed', withText('', ['late.jpeg', photoOf(999)]), ...photos)

    expect((await find(content)).notSaved).toEqual([{ name: 'late.jpeg', problem: 'too_many' }])
  })
})

describe('an email that is the receipt', () => {
  it('is printed when it has only text', async () => {
    const { receipts } = await find(html('<p>Total 5.00</p>'))

    expect(receipts).toMatchObject([{ name: 'The email itself', contentType: 'application/pdf' }])
  })

  it('is printed with its sender, date and subject', async () => {
    await find(html('<p>Total 5.00</p>'))

    expect(inbox.browser.prints[0]).toMatchObject({
      html: expect.stringMatching(
        /From:<\/b> A &#60;a@example\.com&#62;.*Date:<\/b> Thu, 24 Dec 2026 10:00:00 \+0100.*Subject:<\/b> Fwd: Your receipt.*<p>Total 5\.00<\/p>/s,
      ),
    })
  })

  it('is printed when its only file is the logo of a signature', async () => {
    expect(await namesIn(group('mixed', plain('Total 5.00'), logo))).toEqual([
      'The email itself: application/pdf',
    ])
  })

  it('is printed with the pictures of its layout', async () => {
    const small = testPicture('png', { width: 600, height: 200 })
    const picture = inline('a.png', 'image/png', small, 'Content-ID: <a@x>')
    await find(group('related', html('<img src="cid:a@x">'), picture))

    expect(inbox.browser.prints[0]).toMatchObject({
      html: expect.stringContaining('<img src="data:image/png;base64,'),
    })
  })

  it('has the same ID on every try', async () => {
    const [first, again] = [await find(plain('Total 5.00')), await find(plain('Total 5.00'))]

    expect(again.receipts[0].id).toBe(first.receipts[0].id)
  })

  it('isn’t printed when it has a file', async () => {
    await find(group('mixed', plain('Total 5.00'), photo(1)))

    expect(inbox.browser.prints).toEqual([])
  })

  it.each([
    ['nothing at all', NOTHING],
    ['only a logo', logo],
  ])('gives nothing with %s', async (_, content) => {
    expect(await find(content)).toEqual({ receipts: [], notSaved: [] })
  })
})

describe('what can’t be saved', () => {
  it('is every file after 20 receipts, and those aren’t prepared', async () => {
    const photos = Array.from({ length: 22 }, (_, i) => photo(i))
    const { receipts, notSaved } = await find(group('mixed', ...photos))

    expect([receipts.length, inbox.images.conversions.length, notSaved]).toEqual([
      20,
      20,
      [
        { name: 'IMG_20.heic', problem: 'too_many' },
        { name: 'IMG_21.heic', problem: 'too_many' },
      ],
    ])
  })

  it('is a PDF over 5 MB', async () => {
    const fits = attached('fits.pdf', 'application/pdf', pdfOf(MAX_RECEIPT_BYTES))
    const large = attached('large.pdf', 'application/pdf', pdfOf(MAX_RECEIPT_BYTES + 1))
    const { receipts, notSaved } = await find(group('mixed', fits, large))

    expect([receipts.map(({ name }) => name), notSaved]).toEqual([
      ['fits.pdf'],
      [{ name: 'large.pdf', problem: 'too_large' }],
    ])
  })

  it('is an unreadable file, and the email isn’t printed instead', async () => {
    const broken = attached('scan.pdf', 'application/pdf', new Uint8Array([1, 2, 3]))

    expect([await find(group('mixed', plain('Hi'), broken)), inbox.browser.prints]).toEqual([
      { receipts: [], notSaved: [{ name: 'scan.pdf', problem: 'unreadable' }] },
      [],
    ])
  })

  it('is a picture that Images can’t read', async () => {
    inbox.images.failNext('info', 9516)

    expect((await find(group('mixed', photo(1)))).notSaved).toEqual([
      { name: 'IMG_1.heic', problem: 'unreadable' },
    ])
  })

  it('is an email whose PDF is over 5 MB', async () => {
    const long = new TextDecoder().decode(pdfOf(MAX_RECEIPT_BYTES + 1))
    inbox.browser.failNext(200, long)

    expect(await find(plain('Total 5.00'))).toEqual({
      receipts: [],
      notSaved: [{ name: 'The email itself', problem: 'too_large' }],
    })
  })
})

describe('what another try can help', () => {
  it('is an error of Images', async () => {
    inbox.images.failNext('output', 9422)

    await expect(find(group('mixed', photo(1)))).rejects.toThrow('IMAGES_ERROR')
  })

  it('is an error of the browser', async () => {
    inbox.browser.failNext(500)

    await expect(find(plain('Total 5.00'))).rejects.toThrow('without a PDF')
  })
})
