import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getEditableExpense, removeExpense } from '../db/expense-actions.js'
import { getReceipt, getUnlinkedReceipts } from '../db/receipts.js'
import { saveNewExpense } from '../db/save-expense.js'
import { getTestDb, setupTestDb } from '../test-utils.js'
import { storeToken } from './api-client.js'
import { linkReceipt, uploadWaitingReceipts } from './receipt-upload.js'
import { waitingReceipts } from './waiting-receipts.js'

const ID = '11111111-1111-4111-8111-111111111111'
let expenseId: string
let respond: () => Promise<Response>

const ok = (): Response => new Response('{"ok":true}')

beforeEach(async () => {
  await setupTestDb()
  const { db, state } = getTestDb()
  storeToken('test-token')
  respond = async () => ok()
  vi.spyOn(globalThis, 'fetch').mockImplementation(() => respond())
  for (const r of await waitingReceipts.list(state.userId)) await waitingReceipts.remove(r.id)
  const [panel] = await db.query<{ id: string }>(
    'SELECT id FROM panels WHERE route_id = ? AND is_default = 1',
    [state.personalRouteId],
  )
  const [category] = await db.query<{ id: string }>(
    'SELECT id FROM categories WHERE route_id = ?',
    [state.personalRouteId],
  )
  const expense = await saveNewExpense(db, state.userId, {
    panelId: panel.id,
    categoryId: category.id,
    amount: 1250,
    currency: 'USD',
    date: '2026-01-05',
  })
  expenseId = expense.id
  await waitingReceipts.put({
    id: ID,
    userId: state.userId,
    expenseKey: null,
    contentType: 'image/jpeg',
    bytes: new Uint8Array([0xff, 0xd8, 0xff]).buffer,
    createdAt: '2026-01-05T00:00:00.000Z',
  })
})

afterEach(() => {
  vi.restoreAllMocks()
})

const upload = (options?: { retry?: boolean }): Promise<string[]> => {
  const { db, state } = getTestDb()
  return uploadWaitingReceipts(db, state.userId, options)
}
const waiting = () => waitingReceipts.list(getTestDb().state.userId)

describe('uploading waiting receipts', () => {
  it('creates the row and clears the file after the upload succeeds', async () => {
    // #when
    const uploaded = await upload()

    // #then
    expect(uploaded).toEqual([ID])
    expect(await getUnlinkedReceipts(getTestDb().db)).toHaveLength(1)
    expect(await waiting()).toEqual([])
  })

  it('keeps the file and creates no row while offline', async () => {
    // #given
    respond = async () => {
      throw new TypeError('offline')
    }

    // #when
    await upload()

    // #then
    expect(await getReceipt(getTestDb().db, ID)).toBeNull()
    expect(await waiting()).toHaveLength(1)
  })

  it('ends with one row when the app closed between creating the row and clearing the file', async () => {
    // #given
    const [file] = await waiting()
    await upload()
    await waitingReceipts.put(file)

    // #when
    await upload()

    // #then
    expect(await getUnlinkedReceipts(getTestDb().db)).toHaveLength(1)
    expect(await waiting()).toEqual([])
  })

  it('attaches the receipt when the expense is saved during the upload', async () => {
    // #given
    const { db, state } = getTestDb()
    let finish!: (response: Response) => void
    respond = () => new Promise((resolve) => (finish = resolve))
    const uploading = upload()
    await vi.waitFor(() => expect(finish).toBeDefined())

    // #when
    await linkReceipt(db, state.userId, ID, expenseId)
    finish(ok())
    await uploading

    // #then
    expect((await getReceipt(db, ID))?.expense_key).toBe(expenseId)
  })

  it('attaches the receipt when the expense is saved after the upload', async () => {
    // #given
    const { db, state } = getTestDb()
    await upload()

    // #when
    await linkReceipt(db, state.userId, ID, expenseId)

    // #then
    expect((await getReceipt(db, ID))?.expense_key).toBe(expenseId)
  })

  it('stops and explains when storage is full, until the user retries', async () => {
    // #given
    respond = async () =>
      new Response(JSON.stringify({ error: 'Receipt storage is full', code: 'storage_full' }), {
        status: 413,
      })
    await upload()
    const [stopped] = await waiting()
    respond = async () => ok()

    // #when
    const automatic = await upload()
    const retried = await upload({ retry: true })

    // #then
    expect(stopped.problem).toBe('Receipt storage is full')
    expect(automatic).toEqual([])
    expect(retried).toEqual([ID])
  })

  it('keeps a link the user makes while the upload is being refused', async () => {
    // #given
    const { db, state } = getTestDb()
    const read = waitingReceipts.get
    let linking: Promise<void> | undefined
    respond = async () => {
      vi.spyOn(waitingReceipts, 'get').mockImplementationOnce(async (id) => {
        const beforeLink = await read(id)
        linking = linkReceipt(db, state.userId, ID, expenseId)
        await Promise.race([linking, new Promise((resolve) => setTimeout(resolve, 50))])
        return beforeLink
      })
      return new Response(
        JSON.stringify({ error: 'Receipt storage is full', code: 'storage_full' }),
        { status: 413 },
      )
    }

    // #when
    await upload()
    await linking

    // #then
    const [stopped] = await waiting()
    expect(stopped).toMatchObject({ problem: 'Receipt storage is full', expenseKey: expenseId })
  })
})

describe('after a failed upload', () => {
  it('sends the file again on the next call', async () => {
    // #given
    respond = async () => new Response('{}', { status: 500 })
    await upload()
    respond = async () => ok()

    // #when
    const again = await upload()

    // #then
    expect(again).toEqual([ID])
  })
})

describe('linking when the app closed between creating the row and clearing the file', () => {
  const rowWithFileLeft = async (expenseKey: string | null): Promise<void> => {
    const [file] = await waiting()
    await waitingReceipts.put({ ...file, expenseKey })
    await upload()
    await waitingReceipts.put({ ...file, expenseKey })
  }

  it('removes the receipt with its expense and leaves it there after the retry', async () => {
    // #given
    const { db, state } = getTestDb()
    await rowWithFileLeft(null)
    await linkReceipt(db, state.userId, ID, expenseId)
    await removeExpense(db, state.userId, (await getEditableExpense(db, state.userId, expenseId))!)

    // #when
    await upload()

    // #then
    const receipt = await getReceipt(db, ID)
    expect(receipt?.expense_key).toBe(expenseId)
    expect(receipt?.deleted_at).not.toBeNull()
    expect(await waiting()).toEqual([])
  })

  it('keeps an unlink and its details after the retry', async () => {
    // #given
    const { db, state } = getTestDb()
    await rowWithFileLeft(expenseId)
    await linkReceipt(db, state.userId, ID, null, { vendor: 'Corner Cafe' })

    // #when
    await upload()

    // #then
    expect(await getReceipt(db, ID)).toMatchObject({ expense_key: null, vendor: 'Corner Cafe' })
    expect(await waiting()).toEqual([])
  })
})

describe('overlapping upload passes', () => {
  const SECOND = '22222222-2222-4222-8222-222222222222'
  let sent: string[]
  let finish: Map<string, (response: Response) => void>

  beforeEach(async () => {
    const [file] = await waiting()
    await waitingReceipts.put({ ...file, id: SECOND, createdAt: '2026-01-06T00:00:00.000Z' })
    sent = []
    finish = new Map()
    vi.mocked(globalThis.fetch).mockImplementation((url) => {
      const id = String(url).split('/').pop()!
      sent.push(id)
      if (sent.indexOf(id) !== sent.length - 1) return Promise.resolve(ok())
      return new Promise((resolve) => finish.set(id, resolve))
    })
  })

  const answer = async (id: string, response: Response = ok()): Promise<void> => {
    await vi.waitFor(() => expect(finish.has(id)).toBe(true))
    finish.get(id)!(response)
    finish.delete(id)
  }

  it('sends each file once and reports it to every caller', async () => {
    // #given
    const first = upload()
    const second = upload()
    await new Promise((resolve) => setTimeout(resolve, 20))

    // #when
    await answer(ID)
    await answer(SECOND)

    // #then
    expect(await Promise.all([first, second])).toEqual([
      [ID, SECOND],
      [ID, SECOND],
    ])
    expect(sent).toEqual([ID, SECOND])
  })

  it('does not resend a file that another pass finished after this one listed it', async () => {
    // #given
    const all = upload()
    await vi.waitFor(() => expect(sent).toEqual([ID]))
    const only = upload({ only: SECOND })
    await answer(SECOND)
    await only

    // #when
    await answer(ID)
    await all

    // #then
    expect(sent).toEqual([ID, SECOND])
  })

  it('does not resend a file that another pass had refused after this one listed it', async () => {
    // #given
    const all = upload()
    await vi.waitFor(() => expect(sent).toEqual([ID]))
    const only = upload({ only: SECOND })
    await answer(
      SECOND,
      new Response(JSON.stringify({ error: 'Use a JPEG file', code: 'wrong_type' }), {
        status: 415,
      }),
    )
    await only

    // #when
    await answer(ID)
    await all

    // #then
    expect(sent).toEqual([ID, SECOND])
  })

  it('still retries a file with a problem while an automatic pass runs', async () => {
    // #given
    const [file] = await waiting()
    await waitingReceipts.put({ ...file, problem: 'Receipt storage is full' })
    const automatic = upload()
    const retried = upload({ retry: true })
    await new Promise((resolve) => setTimeout(resolve, 20))

    // #when
    await answer(ID)
    await answer(SECOND)

    // #then
    expect(await automatic).toEqual([SECOND])
    expect(await retried).toEqual([ID, SECOND])
  })
  it('sends the file itself when the upload a retry joined fails', async () => {
    // #given
    const [, newer] = await waiting()
    await waitingReceipts.put({ ...newer, problem: 'Receipt storage is full' })
    const automatic = upload()
    await vi.waitFor(() => expect(sent).toEqual([ID]))
    const retried = upload({ retry: true })
    await new Promise((resolve) => setTimeout(resolve, 20))

    // #when
    await answer(ID, new Response('{}', { status: 500 }))
    await answer(SECOND)

    // #then
    expect(await retried).toEqual([ID, SECOND])
    expect(await automatic).toEqual([])
  })

  it('makes one extra attempt when two retries join an upload that keeps failing', async () => {
    // #given
    let release!: () => void
    const released = new Promise<void>((resolve) => (release = resolve))
    vi.mocked(globalThis.fetch).mockImplementation(async (url) => {
      sent.push(String(url).split('/').pop()!)
      await released
      return new Response('{}', { status: 500 })
    })
    const automatic = upload()
    await vi.waitFor(() => expect(sent).toEqual([ID]))
    const retries = [upload({ retry: true }), upload({ retry: true })]
    await new Promise((resolve) => setTimeout(resolve, 20))

    // #when
    release()
    await Promise.all([automatic, ...retries])

    // #then
    expect(sent).toEqual([ID, ID])
  })
})
