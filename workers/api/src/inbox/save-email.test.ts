import PostalMime from 'postal-mime'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getUnlinkedReceipts } from '@pancakemaker/ledger/receipts'
import { anotherDevice, firstDevice, syncDevice, testPerson } from '../ai/test-device.js'
import { startEmail } from './inbox-record.js'
import { saveEmail, type Saved } from './save-email.js'
import { attached, group, plain, rawEmail, type TestPart } from './test-emails.js'
import { createTestInbox, type TestInbox } from './test-inbox.js'
import { testPdf, testPicture } from './test-media.js'

const PERSON = testPerson('a')
const NOW = new Date('2026-12-24T10:00:00Z')
const MINUTE = 60_000
const ONE_MB = String(1)

let inbox: TestInbox

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
  inbox = createTestInbox()
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

const photo = (n: number, kilobytes = 1): TestPart =>
  attached(
    `IMG_${n}.jpeg`,
    'image/jpeg',
    testPicture('jpeg', { width: 1000 + n, bytes: [kilobytes * 1024, 1000, 1000] }),
  )

async function save(content: TestPart, env = inbox.env): Promise<Saved> {
  const headers = ['From: A <a@example.com>', 'Subject: Fwd: Your receipt']
  const email = await PostalMime.parse(rawEmail(headers, content))
  await startEmail(inbox.db, { id: 'email-1', userId: PERSON.id }, NOW)
  return saveEmail(env, { id: 'email-1', userId: PERSON.id, email }, NOW)
}

const TWO = group('mixed', plain('Hi'), photo(1), photo(2))

interface Stored {
  receipts: number
  kept: number
  removed: number
}

/** How many receipts a new device gets, and how many files are kept and marked as removed. */
async function stored(): Promise<Stored> {
  const device = await anotherDevice(inbox.db, PERSON)
  const files = await inbox.db
    .prepare('SELECT deleted_at FROM receipt_files')
    .bind()
    .all<{ deleted_at: string | null }>()
  const removed = files.results.filter((file) => file.deleted_at !== null).length
  return {
    receipts: (await getUnlinkedReceipts(device.db)).length,
    kept: files.results.length - removed,
    removed,
  }
}

describe('a saved email', () => {
  it('waits in Receipts to review on every device', async () => {
    const device = await firstDevice(inbox.db, PERSON)
    await save(attached('bill.pdf', 'application/pdf', testPdf()))
    await syncDevice(inbox.db, device)

    expect(await getUnlinkedReceipts(device.db)).toMatchObject([
      {
        content_type: 'application/pdf',
        byte_size: testPdf().byteLength,
        description: 'Your receipt',
        vendor: null,
        scan_status: 'none',
        created_at: NOW.toISOString(),
      },
    ])
  })

  it('has its files where the app looks for them', async () => {
    const device = await firstDevice(inbox.db, PERSON)
    await save(TWO)
    await syncDevice(inbox.db, device)

    const receipts = await getUnlinkedReceipts(device.db)
    expect([...inbox.r2.objects.keys()].sort()).toEqual(
      receipts.map(({ id }) => `${PERSON.id}/${id}`).sort(),
    )
  })

  it('is listed for a connected AI', async () => {
    await firstDevice(inbox.db, PERSON)
    await save(TWO)
    const { AI_LEDGER } = inbox.env
    const copy = AI_LEDGER.get(AI_LEDGER.idFromName(PERSON.id))

    expect((await copy.trayReceipts(PERSON)).receipts).toMatchObject([
      { description: 'Your receipt' },
      { description: 'Your receipt' },
    ])
  })

  it('says how many receipts it had', async () => {
    expect(await save(TWO)).toEqual({ saved: 2, notSaved: [] })
  })

  it('is done, also when there was nothing in it', async () => {
    await save({ headers: [], body: '' })

    expect(await startEmail(inbox.db, { id: 'email-1', userId: PERSON.id }, NOW)).toBe('done')
  })
})

describe('storage without enough room', () => {
  it('takes every file that still fits', async () => {
    const env = { ...inbox.env, RECEIPT_STORAGE_MB: ONE_MB }
    const files = [photo(1, 450), photo(2, 450), photo(3, 450), photo(4, 50)]

    expect(await save(group('mixed', ...files), env)).toEqual({
      saved: 3,
      notSaved: [{ name: 'IMG_3.jpeg', problem: 'storage_full' }],
    })
  })
})

describe('a try that fails', () => {
  const failingPut = (failAt: number): TestInbox['env'] => {
    let puts = 0
    const put = (async (key: string, value: ArrayBuffer) => {
      puts += 1
      if (puts === failAt) throw new Error('R2 is unavailable')
      return inbox.r2.bucket.put(key, value)
    }) as R2Bucket['put']
    return { ...inbox.env, RECEIPTS: { ...inbox.r2.bucket, put } }
  }

  type Batch = D1Database['batch']
  const withBatch = (batch: Batch): TestInbox['env'] => ({
    ...inbox.env,
    DB: { ...inbox.db, batch } as D1Database,
  })
  const failingOnce = (runFirst: boolean): TestInbox['env'] => {
    let calls = 0
    return withBatch((async (statements: D1PreparedStatement[]) => {
      calls += 1
      if (calls > 1) return inbox.db.batch(statements)
      if (runFirst) await inbox.db.batch(statements)
      throw new Error('D1 is unavailable')
    }) as Batch)
  }

  it('at a file marks the ones that it stored as removed', async () => {
    await expect(save(TWO, failingPut(2))).rejects.toThrow('R2 is unavailable')

    expect(await stored()).toEqual({ receipts: 0, kept: 0, removed: 2 })
  })

  it('at a file can be done again', async () => {
    await save(TWO, failingPut(2)).catch(() => null)
    await save(TWO)

    expect(await stored()).toEqual({ receipts: 2, kept: 2, removed: 0 })
  })

  it('at the receipts marks the files as removed', async () => {
    await expect(save(TWO, failingOnce(false))).rejects.toThrow('D1 is unavailable')

    expect(await stored()).toEqual({ receipts: 0, kept: 0, removed: 2 })
  })

  it('at the receipts can be done again', async () => {
    await save(TWO, failingOnce(false)).catch(() => null)
    await save(TWO)

    expect(await stored()).toEqual({ receipts: 2, kept: 2, removed: 0 })
  })

  it('only after everything was saved keeps the receipts and their files', async () => {
    await expect(save(TWO, failingOnce(true))).rejects.toThrow('D1 is unavailable')

    expect([
      await stored(),
      await startEmail(inbox.db, { id: 'email-1', userId: PERSON.id }, NOW),
    ]).toEqual([{ receipts: 2, kept: 2, removed: 0 }, 'done'])
  })

  it('reports its own error when cleaning up fails too, and logs only a name', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    let calls = 0
    const env = withBatch((async () => {
      calls += 1
      throw new TypeError(calls === 1 ? 'The first error' : 'About a@example.com')
    }) as Batch)

    await expect(save(TWO, env)).rejects.toThrow('The first error')
    expect(log.mock.calls).toEqual([['Inbox: cleaning up failed', { error: 'TypeError' }]])
  })
})

describe('a try that takes too long', () => {
  it('stores nothing, because another one may have started', async () => {
    const info = inbox.env.IMAGES.info.bind(inbox.env.IMAGES)
    const slow = async (stream: ReadableStream<Uint8Array>): Promise<ImageInfoResponse> => {
      vi.setSystemTime(new Date(NOW.getTime() + 9 * MINUTE))
      return info(stream)
    }
    const env = { ...inbox.env, IMAGES: { ...inbox.env.IMAGES, info: slow } as ImagesBinding }

    await expect(save(TWO, env)).rejects.toThrow('took too long')
    expect(inbox.r2.objects.size).toBe(0)
  })
})
