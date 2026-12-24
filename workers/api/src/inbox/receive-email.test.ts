import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest'
import { getUnlinkedReceipts, type ReceiptRow } from '@pancakemaker/ledger/receipts'
import { anotherDevice, firstDevice, syncDevice, testPerson } from '../ai/test-device.js'
import { addTestConnection, connectClient, JWT_SECRET } from '../ai/test-mcp.js'
import { createToken } from '../lib/jwt.js'
import type { Bindings } from '../types.js'
import worker from '../worker.js'
import { attached, group, html, plain, PROVEN, rawEmail, type TestPart } from './test-emails.js'
import { createTestInbox, type TestInbox } from './test-inbox.js'
import { testPdf, testPicture } from './test-media.js'

const PERSON = testPerson('a')
const NOW = new Date('2026-12-24T10:00:00Z')
const MINUTE = 60_000
const FROM = `From: A <${PERSON.email}>`

const PDF = attached('bill.pdf', 'application/pdf', testPdf())
const photo = (n: number): TestPart =>
  attached(`IMG_${n}.jpeg`, 'image/jpeg', testPicture('jpeg', { width: 1000 + n }))
const TWO = group('mixed', plain('Hi'), photo(1), photo(2))
const BROKEN = attached('scan.pdf', 'application/pdf', new Uint8Array([1]))

let inbox: TestInbox
let sent: { to: string; subject: string; html: string }[]
let resendStatus: number
let info: MockInstance<typeof console.log>

beforeEach(async () => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
  inbox = createTestInbox()
  Object.assign(inbox.env, { RESEND_API_KEY: 'key', EMAIL_FROM: 'noreply@example.com' })
  sent = []
  resendStatus = 200
  vi.stubGlobal('fetch', async (_url: string, { body }: { body: string }) => {
    sent.push(JSON.parse(body))
    return Response.json({ id: '1' }, { status: resendStatus })
  })
  info = vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  await inbox.db
    .prepare('INSERT INTO users (id, email, created_at, updated_at) VALUES (?, ?, ?, ?)')
    .bind(PERSON.id, PERSON.email, PERSON.created_at, PERSON.created_at)
    .run()
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

interface Arrival {
  headers?: string[]
  messageId?: string
  sender?: string
  env?: Bindings
}

/** What the sender's mail service is told: accepted, refused for good, or an error for now. */
async function receive(
  content: TestPart,
  { headers = [PROVEN, FROM], messageId = '1', sender = PERSON.email, env }: Arrival = {},
): Promise<string> {
  const raw = rawEmail(
    [...headers, `Message-ID: <${messageId}@example.com>`, 'Subject: Fwd: Your order'],
    content,
  )
  let answer = 'accepted'
  const message = {
    from: sender,
    to: 'receipts@example.com',
    raw: new Response(raw as BodyInit).body,
    setReject: (reason: string) => {
      answer = `rejected: ${reason}`
    },
  } as unknown as ForwardableEmailMessage
  await worker.email(message, env ?? inbox.env)
  return answer
}

const tray = async (): Promise<ReceiptRow[]> =>
  getUnlinkedReceipts((await anotherDevice(inbox.db, PERSON)).db)

const count = async (sql: string): Promise<number> =>
  (await inbox.db.prepare(`SELECT COUNT(*) AS n ${sql}`).bind().first<{ n: number }>())!.n

const removedFiles = (): Promise<number> => count('FROM receipt_files WHERE deleted_at IS NOT NULL')

const everythingStored = async (): Promise<number[]> => [
  await count('FROM inbox_emails'),
  await count('FROM receipt_files'),
  await count('FROM sync_log'),
  inbox.r2.objects.size,
  sent.length,
]

describe('a forwarded receipt', () => {
  it('waits in Receipts to review', async () => {
    const device = await firstDevice(inbox.db, PERSON)
    await receive(group('mixed', html('<p>See the bill</p>'), PDF))
    await syncDevice(inbox.db, device)

    expect(await getUnlinkedReceipts(device.db)).toMatchObject([
      { description: 'Your order', content_type: 'application/pdf' },
    ])
  })

  it('opens in the app', async () => {
    await receive(PDF)
    const [{ id }] = await tray()
    const request = new Request(`https://api.example.com/receipts/${id}/file`, {
      headers: { Authorization: `Bearer ${await createToken(PERSON.id, JWT_SECRET)}` },
    })
    const answer = await worker.fetch(request, inbox.env, {} as ExecutionContext)

    expect(new Uint8Array(await answer.arrayBuffer())).toEqual(testPdf())
  })

  it('is on the list of a connected AI', async () => {
    await firstDevice(inbox.db, PERSON)
    await receive(PDF)
    const client = await connectClient(
      inbox.env,
      await addTestConnection(inbox.db, PERSON.id, 'connection-1'),
    )

    const { content } = await client.callTool({ name: 'list_receipts', arguments: {} })
    expect(JSON.stringify(content)).toContain('Your order')
  })
})

describe('an email that is dropped without a trace', () => {
  const OTHER = 'From: B <b@example.com>'

  it.each([
    ['its sender isn’t proven', [FROM], 'not_proven'],
    ['its sender has no account', [PROVEN, OTHER], 'no_account'],
    [
      'the address of an account is only in the name',
      [PROVEN, `From: "${PERSON.email}" <b@example.com>`],
      'no_account',
    ],
  ])('because %s', async (_, headers, reason) => {
    expect(await receive(TWO, { headers })).toBe('accepted')
    expect([await everythingStored(), info.mock.calls]).toEqual([
      [0, 0, 0, 0, 0],
      [['Inbox: email dropped', { reason }]],
    ])
  })

  it('before its content is read', async () => {
    let nested = plain('Hi')
    for (let i = 0; i < 300; i++) nested = group('mixed', nested)

    expect(await receive(nested, { headers: [PROVEN, OTHER] })).toBe('accepted')
    await expect(receive(nested)).rejects.toThrow()
  })
})

describe('an email that comes twice', () => {
  it('adds nothing the second time', async () => {
    await receive(TWO)
    await receive(TWO, { headers: ['Received: from b.example.com', PROVEN, FROM] })

    expect(await tray()).toHaveLength(2)
  })

  it('gets no second reply', async () => {
    await receive(BROKEN)
    await receive(BROKEN)

    expect(sent).toHaveLength(1)
  })

  it('at the same moment is refused for now once', async () => {
    const results = await Promise.allSettled([receive(TWO), receive(TWO)])

    expect([results.map(({ status }) => status).sort(), (await tray()).length]).toEqual([
      ['fulfilled', 'rejected'],
      2,
    ])
  })

  it('is finished by the second one if the Worker was stopped in the first', async () => {
    const reachedTheEnd = new Promise<void>((resolve) => {
      const batch = (): Promise<never> => {
        resolve()
        return new Promise(() => {})
      }
      void receive(TWO, {
        env: { ...inbox.env, DB: { ...inbox.db, batch } as unknown as D1Database },
      })
    })
    await reachedTheEnd
    expect([inbox.r2.objects.size, (await tray()).length]).toEqual([2, 0])

    vi.setSystemTime(new Date(NOW.getTime() + 11 * MINUTE))
    await receive(TWO)

    expect([inbox.r2.objects.size, (await tray()).length, await removedFiles()]).toEqual([2, 2, 0])
  })
})

describe('an error that may pass', () => {
  const NO_FILES = plain('Total 5.00')
  const failing = (): never => {
    throw new Error('D1 is unavailable')
  }

  it.each<[string, TestPart, () => Bindings | void]>([
    ['storage', TWO, () => inbox.r2.failNextPut()],
    ['Images', TWO, () => inbox.images.failNext('info')],
    ['the browser', NO_FILES, () => inbox.browser.failNext(500)],
    ['the database', TWO, () => ({ ...inbox.env, DB: { ...inbox.db, batch: failing } as never })],
  ])('of %s refuses the email for now, and the next try works', async (_, content, fail) => {
    const env = fail() ?? undefined
    await expect(receive(content, { env })).rejects.toThrow()
    expect([sent.length, (await tray()).length]).toEqual([0, 0])

    vi.setSystemTime(new Date(NOW.getTime() + 11 * MINUTE))
    await receive(content)

    expect((await tray()).length).toBe(content === TWO ? 2 : 1)
    expect(await removedFiles()).toBe(0)
  })
})

describe('a reply', () => {
  const subjects = (): string[] => sent.map(({ subject }) => subject)

  it('says that there was no receipt', async () => {
    await receive({ headers: [], body: '' })

    expect(sent).toMatchObject([{ to: PERSON.email, subject: 'No receipt found' }])
  })

  it('names what wasn’t saved', async () => {
    await receive(group('mixed', photo(1), BROKEN))

    expect(sent).toMatchObject([
      {
        subject: 'Some receipts weren’t saved',
        html: expect.stringContaining('scan.pdf can’t be read'),
      },
    ])
  })

  it('comes once when the daily limit is reached', async () => {
    for (let i = 1; i <= 52; i++) await receive(photo(1), { messageId: String(i) })

    expect([subjects(), (await tray()).length]).toEqual([['Your receipts weren’t saved'], 50])
  })

  it('isn’t sent when everything was saved', async () => {
    await receive(TWO)

    expect(sent).toEqual([])
  })

  it.each([
    ['with Auto-Submitted', { headers: [PROVEN, FROM, 'Auto-Submitted: auto-replied'] }],
    ['without a sender', { sender: '' }],
  ])('isn’t sent to an automatic email %s', async (_, arrival) => {
    await receive(BROKEN, arrival)

    expect(sent).toEqual([])
  })

  it('that fails doesn’t undo what was saved', async () => {
    resendStatus = 500

    expect(await receive(group('mixed', photo(1), BROKEN))).toBe('accepted')
    expect(await tray()).toHaveLength(1)
  })
})

describe('a server without the inbox', () => {
  it.each(['IMAGES', 'BROWSER', 'RECEIPTS'])('refuses every email without %s', async (name) => {
    expect(await receive(TWO, { env: { ...inbox.env, [name]: undefined } })).toBe(
      'rejected: This address does not receive email',
    )
    expect(await everythingStored()).toEqual([0, 0, 0, 0, 0])
  })
})
