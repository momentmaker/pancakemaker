import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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
    respond = async () =>
      new Response(JSON.stringify({ error: 'Receipt storage is full', code: 'storage_full' }), {
        status: 413,
      })
    const read = waitingReceipts.get
    let linking: Promise<void> | undefined
    vi.spyOn(waitingReceipts, 'get').mockImplementationOnce(async (id) => {
      const beforeLink = await read(id)
      linking = linkReceipt(db, state.userId, ID, expenseId)
      await Promise.race([linking, new Promise((resolve) => setTimeout(resolve, 50))])
      return beforeLink
    })

    // #when
    await upload()
    await linking

    // #then
    const [stopped] = await waiting()
    expect(stopped).toMatchObject({ problem: 'Receipt storage is full', expenseKey: expenseId })
  })
})
