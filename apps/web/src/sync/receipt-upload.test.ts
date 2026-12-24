import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { getEditableExpense, removeExpense } from '@pancakemaker/ledger/expense-actions'
import { getExpenseReceipts, getReceipt, getUnlinkedReceipts } from '@pancakemaker/ledger/receipts'
import { saveNewExpense } from '@pancakemaker/ledger/save-expense'
import { getTestDb, setupTestDb } from '../test-utils.js'
import { storeToken } from './api-client.js'
import {
  discardReceipt,
  linkReceipt,
  restoreReceipt,
  uploadWaitingReceipts,
} from './receipt-upload.js'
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
  return uploadWaitingReceipts(db, state.userId, options).then((pass) => pass.uploaded)
}
const pass = (options?: { retry?: boolean }): ReturnType<typeof uploadWaitingReceipts> => {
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

  it('keeps the time the file was added, in the row and in the synced entry', async () => {
    // #when
    await upload()

    // #then
    const { db } = getTestDb()
    const row = (await getReceipt(db, ID))!
    const [entry] = await db.query<{ payload: string }>(
      "SELECT payload FROM sync_log WHERE table_name = 'receipts' AND action = 'create'",
    )
    const added = '2026-01-05T00:00:00.000Z'
    expect([row.created_at, JSON.parse(entry.payload).created_at]).toEqual([added, added])
    expect(row.updated_at > added).toBe(true)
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
    vi.spyOn(waitingReceipts, 'list')
    vi.spyOn(waitingReceipts, 'get')
    vi.mocked(globalThis.fetch).mockImplementation((url) => {
      const id = String(url).split('/').pop()!
      sent.push(id)
      if (sent.indexOf(id) !== sent.length - 1) return Promise.resolve(ok())
      return new Promise((resolve) => finish.set(id, resolve))
    })
  })

  /** Waits until all passes have read what waits, however slow that is. */
  const everyPassJoined = async (): Promise<void> => {
    const reads = (): Promise<unknown>[] =>
      [vi.mocked(waitingReceipts.list), vi.mocked(waitingReceipts.get)].flatMap(({ mock }) =>
        mock.results.map(({ value }) => value as Promise<unknown>),
      )
    let known = 0
    while (known < reads().length) {
      known = reads().length
      await Promise.all(reads())
      await new Promise((resolve) => setTimeout(resolve, 0))
    }
  }

  const answer = async (id: string, response: Response = ok()): Promise<void> => {
    await vi.waitFor(() => expect(finish.has(id)).toBe(true))
    finish.get(id)!(response)
    finish.delete(id)
  }

  it('sends each file once and reports it to every caller', async () => {
    // #given
    const first = upload()
    const second = upload()
    await everyPassJoined()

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
    await everyPassJoined()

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
    await everyPassJoined()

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
    await everyPassJoined()

    // #when
    release()
    await Promise.all([automatic, ...retries])

    // #then
    expect(sent).toEqual([ID, ID])
  })
})

describe('discarding a receipt', () => {
  const discard = () => discardReceipt(getTestDb().db, getTestDb().state.userId, ID)
  const restore = (removed: Awaited<ReturnType<typeof discard>>): Promise<void> =>
    restoreReceipt(getTestDb().db, getTestDb().state.userId, ID, removed!.file)
  const loggedEntries = async (): Promise<{ action: string; deleted: boolean }[]> => {
    const rows = await getTestDb().db.query<{ action: string; payload: string }>(
      "SELECT action, payload FROM sync_log WHERE table_name = 'receipts' ORDER BY id",
    )
    return rows.map((row) => ({
      action: row.action,
      deleted: Boolean((JSON.parse(row.payload) as { deleted_at?: string }).deleted_at),
    }))
  }
  const startUpload = async (): Promise<{
    uploading: Promise<string[]>
    finish: (response: Response) => void
  }> => {
    let finish: ((response: Response) => void) | undefined
    respond = () => new Promise((resolve) => (finish = resolve))
    const uploading = upload()
    await vi.waitFor(() => expect(finish).toBeDefined())
    return { uploading, finish: finish! }
  }

  beforeEach(async () => {
    const [file] = await waiting()
    await waitingReceipts.put({ ...file, expenseKey: expenseId })
  })

  it('removes a waiting file and creates no row', async () => {
    // #when
    await discard()
    await upload()

    // #then
    expect(await waiting()).toEqual([])
    expect(await getReceipt(getTestDb().db, ID)).toBeNull()
  })

  it('puts a waiting file back', async () => {
    // #given
    const [original] = await waiting()
    const removed = await discard()

    // #when
    await restore(removed)

    // #then
    expect(await waiting()).toEqual([original])
  })

  it('marks an uploaded receipt deleted and brings it back', async () => {
    // #given
    await upload()

    // #when
    const file = await discard()
    const removed = await getReceipt(getTestDb().db, ID)
    await restore(file)

    // #then
    expect(removed?.deleted_at).not.toBeNull()
    expect(await getExpenseReceipts(getTestDb().db, expenseId)).toHaveLength(1)
  })

  it('creates the row already deleted when the upload succeeds afterwards', async () => {
    // #given
    const { uploading, finish } = await startUpload()

    // #when
    await discard()
    finish(ok())
    const uploaded = await uploading

    // #then
    const receipt = await getReceipt(getTestDb().db, ID)
    expect(receipt?.expense_key).toBe(expenseId)
    expect(receipt?.deleted_at).not.toBeNull()
    expect(uploaded).toEqual([])
    expect(await loggedEntries()).toEqual([
      { action: 'create', deleted: false },
      { action: 'update', deleted: true },
    ])
  })

  it('brings the receipt back when Undo comes after that upload finished', async () => {
    // #given
    const { uploading, finish } = await startUpload()
    const file = await discard()
    finish(ok())
    await uploading

    // #when
    await restore(file)

    // #then
    expect(await getExpenseReceipts(getTestDb().db, expenseId)).toHaveLength(1)
    expect(await waiting()).toEqual([])
  })

  it('ends with one live row when Undo comes before the upload finishes', async () => {
    // #given
    const { uploading, finish } = await startUpload()
    const file = await discard()

    // #when
    await restore(file)
    finish(ok())
    const uploaded = await uploading

    // #then
    expect(uploaded).toEqual([ID])
    expect(await getExpenseReceipts(getTestDb().db, expenseId)).toHaveLength(1)
    expect(await waiting()).toEqual([])
  })

  it('removes both when a row and a file were left', async () => {
    // #given
    const [left] = await waiting()
    await upload()
    await waitingReceipts.put(left)

    // #when
    const file = await discard()
    await upload()
    const removed = await getExpenseReceipts(getTestDb().db, expenseId)
    await restore(file)

    // #then
    expect(removed).toEqual([])
    expect(await waiting()).toEqual([])
    expect(await getExpenseReceipts(getTestDb().db, expenseId)).toHaveLength(1)
  })
})

describe('what an upload pass reports', () => {
  const refuse = async (): Promise<Response> =>
    new Response(JSON.stringify({ error: 'Receipt storage is full', code: 'storage_full' }), {
      status: 413,
    })

  it('reports a newly recorded problem', async () => {
    // #given
    respond = refuse

    // #when
    const result = await pass()

    // #then
    expect(result).toEqual({ uploaded: [], refused: true, createdDeleted: false })
  })

  it('reports nothing when the same problem comes back on a retry', async () => {
    // #given
    respond = refuse
    await pass()

    // #when
    const result = await pass({ retry: true })

    // #then
    expect(result).toEqual({ uploaded: [], refused: false, createdDeleted: false })
  })

  it('reports nothing while offline', async () => {
    // #given
    respond = async () => {
      throw new TypeError('offline')
    }

    // #when
    const result = await pass()

    // #then
    expect(result).toEqual({ uploaded: [], refused: false, createdDeleted: false })
  })

  it('reports a row created already deleted', async () => {
    // #given
    const { db, state } = getTestDb()
    let finish: ((response: Response) => void) | undefined
    respond = () => new Promise((resolve) => (finish = resolve))
    const uploading = pass()
    await vi.waitFor(() => expect(finish).toBeDefined())

    // #when
    await discardReceipt(db, state.userId, ID)
    finish!(ok())

    // #then
    expect(await uploading).toEqual({ uploaded: [], refused: false, createdDeleted: true })
  })
})

it('reports no removal when there is nothing to remove', async () => {
  // #given
  const { db, state } = getTestDb()
  await discardReceipt(db, state.userId, ID)

  // #when
  const again = await discardReceipt(db, state.userId, ID)

  // #then
  expect(again).toBeNull()
})
