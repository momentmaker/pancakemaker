// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Database } from '@pancakemaker/ledger/interface'
import { runMigrations } from '@pancakemaker/ledger/migrations'
import {
  createCategory,
  createExpense,
  createPanel,
  createRoute,
  createUser,
} from '@pancakemaker/ledger/queries'
import { createReceipt } from '@pancakemaker/ledger/receipts'
import * as taxExpenses from '@pancakemaker/ledger/tax-expenses'
import { createTestDatabase } from '@pancakemaker/ledger/test-db'
import { clearToken, storeToken } from '../../sync/api-client'
import { waitingReceipts } from '../../sync/waiting-receipts'
import { readZip } from '../../test-zip'
import { makeTaxPack, type FinishedTaxPack, type TaxPackStep } from './make-tax-pack'

const YEAR = { from: '2026-01-01', to: '2026-12-31' }
const RATES = '{"rates":{"2026-03-02":{"JPY":157.45}}}'

let db: Database
let userId: string
let place: { panelId: string; categoryId: string }
let steps: TaxPackStep[]
let answers: ('retry' | 'continue')[]
let requests: string[]
let respond: (url: string) => Response | Promise<Response>

async function addExpense(description: string, currency = 'USD', amount = 4550): Promise<string> {
  const { id } = await createExpense(db, {
    ...place,
    amount,
    currency,
    date: '2026-03-02',
    description,
  })
  return id
}

async function addStored(id: string, expenseKey: string, byteSize = 10): Promise<void> {
  await createReceipt(db, userId, { id, expenseKey, contentType: 'application/pdf', byteSize })
}

async function addWaiting(id: string, expenseKey: string): Promise<void> {
  await waitingReceipts.put({
    id,
    userId,
    expenseKey,
    contentType: 'image/jpeg',
    bytes: new TextEncoder().encode(`on device ${id}`).buffer as ArrayBuffer,
    createdAt: '2026-03-02T10:00:00.000Z',
  })
}

const make = (change: Partial<Parameters<typeof makeTaxPack>[0]> = {}): Promise<void> =>
  makeTaxPack({
    db,
    userId,
    homeCurrency: 'USD',
    range: YEAR,
    sync: async () => true,
    fileAccess: async () => 'ok',
    signal: new AbortController().signal,
    show: (step) => steps.push(step),
    ask: async (question) => {
      steps.push(question)
      return answers.shift()!
    },
    ...change,
  })

function finished(): FinishedTaxPack {
  const last = steps[steps.length - 1]
  if (last.name !== 'ready') throw new Error(`The last step is ${last.name}`)
  return last.pack
}

const text = (bytes: Uint8Array | undefined): string => new TextDecoder().decode(bytes)
const stepNames = (): string[] => [...new Set(steps.map(({ name }) => name))]

beforeEach(async () => {
  db = createTestDatabase()
  await runMigrations(db)
  userId = (await createUser(db, 'a@example.com', 'USD')).id
  const route = await createRoute(db, userId, 'business')
  const category = await createCategory(db, route.id, 'Travel', '#00ffcc', 0)
  const panel = await createPanel(db, route.id, 'Daily', 'USD', 0)
  place = { panelId: panel.id, categoryId: category.id }
  steps = []
  answers = []
  requests = []
  storeToken('test-token')
  respond = (url) =>
    new Response(url.includes('frankfurter') ? RATES : `stored ${url.split('/').at(-2)}`)
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
    requests.push(String(url))
    return respond(String(url))
  })
})

afterEach(async () => {
  vi.restoreAllMocks()
  clearToken()
  for (const { id } of await waitingReceipts.list(userId)) await waitingReceipts.remove(id)
})

describe('makeTaxPack', () => {
  it('puts the summary, the list, the README and every receipt in one ZIP', async () => {
    // #given
    const hotel = await addExpense('Example Hotel', 'JPY', 2_000_000)
    await addStored('r1', hotel)
    await addStored('r2', hotel)
    await addExpense('Corner Cafe')

    // #when
    await make()

    // #then
    const { file, contents } = finished()
    const files = await readZip(file)
    expect([...files.keys()]).toEqual([
      'summary.html',
      'expenses.csv',
      'README.md',
      'receipts/Travel/2026-03-02 Example Hotel 20000.00 JPY.pdf',
      'receipts/Travel/2026-03-02 Example Hotel 20000.00 JPY (2).pdf',
    ])
    expect([...files.values()].slice(3).map(text)).toEqual(['stored r1', 'stored r2'])
    expect(text(files.get('expenses.csv'))).toContain('Corner Cafe')
    expect(text(files.get('summary.html'))).toContain('172.52 USD')
    expect(text(files.get('README.md'))).toContain('- Total: 172.52 USD\n')
    expect(contents.fileName).toBe('pancakemaker-tax-2026.zip')
  })

  it('takes a file that waits to upload from the device', async () => {
    // #given
    await addWaiting('w1', await addExpense('Corner Cafe'))

    // #when
    await make({ fileAccess: async () => 'signed-out' })

    // #then
    const files = await readZip(finished().file)
    expect(text(files.get('receipts/Travel/2026-03-02 Corner Cafe 45.50.jpg'))).toBe('on device w1')
    expect([requests, finished().noFileAccess]).toEqual([[], null])
  })

  it.each([
    ['before the expenses are read', true],
    ['after they are read', false],
  ])('holds a file once that finishes uploading %s', async (_name, isBefore) => {
    // #given
    const expense = await addExpense('Corner Cafe')
    await addWaiting('w1', expense)
    const finishUpload = async (): Promise<void> => {
      await addStored('w1', expense)
      await waitingReceipts.remove('w1')
    }
    const read = taxExpenses.getTaxExpenses
    vi.spyOn(taxExpenses, 'getTaxExpenses').mockImplementation(async (...args) => {
      if (isBefore) await finishUpload()
      const expenses = await read(...args)
      if (!isBefore) await finishUpload()
      return expenses
    })

    // #when
    await make()

    // #then
    const files = await readZip(finished().file)
    expect([...files].slice(3).map(([, bytes]) => text(bytes))).toEqual(['on device w1'])
  })

  it('sends the rate service only dates and currency codes', async () => {
    // #given
    await addExpense('Example Hotel', 'JPY', 2_000_000)

    // #when
    await make()

    // #then
    expect(requests).toEqual([
      'https://api.frankfurter.dev/v1/2026-02-20..2026-03-02?base=USD&symbols=JPY',
    ])
  })

  it('reports each receipt it gets', async () => {
    // #given
    const expense = await addExpense('Corner Cafe')
    for (const id of ['r1', 'r2']) await addStored(id, expense)

    // #when
    await make()

    // #then
    expect(steps.filter(({ name }) => name === 'files')).toEqual([
      { name: 'files', done: 0, total: 2 },
      { name: 'files', done: 1, total: 2 },
      { name: 'files', done: 2, total: 2 },
    ])
  })

  it('makes no file when there are no expenses', async () => {
    // #when
    await make()

    // #then
    expect(steps.at(-1)).toEqual({ name: 'empty' })
  })

  it('goes on after a failed sync and says so', async () => {
    // #given
    await addExpense('Corner Cafe')

    // #when
    await make({ sync: async () => false })

    // #then
    expect(finished().unsynced).toBe(true)
  })

  it('asks for the failed files again, and only those', async () => {
    // #given
    const expense = await addExpense('Corner Cafe')
    for (const id of ['r1', 'r2']) await addStored(id, expense)
    const answer = respond
    respond = (url) => {
      const isSecondTry = requests.filter((request) => request === url).length > 1
      return url.includes('r2') && !isSecondTry ? new Response('{}', { status: 500 }) : answer(url)
    }
    answers = ['retry']

    // #when
    await make()

    // #then
    expect(steps).toContainEqual({ name: 'missing-files', missing: 1, total: 2 })
    expect(requests.filter((url) => url.includes('r1'))).toHaveLength(1)
    expect(finished().contents.counts.missingFiles).toBe(0)
  })

  it('continues without the files that can’t be downloaded, and names them', async () => {
    // #given
    const expense = await addExpense('Corner Cafe')
    await addStored('r1', expense)
    respond = () => new Response('{}', { status: 404 })
    answers = ['continue']

    // #when
    await make()

    // #then
    const csv = text((await readZip(finished().file)).get('expenses.csv'))
    expect(csv).toContain('Receipt not included')
  })

  it.each(['signed-out', 'not-set-up'] as const)(
    'leaves out files it can’t reach when %s, without asking',
    async (access) => {
      // #given
      await addStored('r1', await addExpense('Corner Cafe'))

      // #when
      await make({ fileAccess: async () => access })

      // #then
      const { noFileAccess, contents } = finished()
      expect([noFileAccess, contents.counts.missingFiles, requests]).toEqual([access, 1, []])
    },
  )

  it('tries the rates again when asked to', async () => {
    // #given
    await addExpense('Example Hotel', 'JPY', 2_000_000)
    respond = () => (requests.length > 1 ? new Response(RATES) : new Response('', { status: 503 }))
    answers = ['retry']

    // #when
    await make()

    // #then
    expect([stepNames().includes('no-rates'), finished().contents.totals.home]).toEqual([
      true,
      12702,
    ])
  })

  it('continues without rates, with a total for each currency', async () => {
    // #given
    await addExpense('Example Hotel', 'JPY', 2_000_000)
    respond = () => new Response('', { status: 503 })
    answers = ['continue']

    // #when
    await make()

    // #then
    expect(finished().contents.totals).toEqual({
      count: 1,
      home: 0,
      unconverted: [{ currency: 'JPY', amount: 2_000_000 }],
    })
  })

  it('asks before it gets more than 200 MB', async () => {
    // #given
    const expense = await addExpense('Corner Cafe')
    await addStored('r1', expense, 150_000_000)
    await addStored('r2', expense, 60_000_000)
    let requestsWhenAsked = -1

    // #when
    await make({
      ask: async (question) => {
        steps.push(question)
        requestsWhenAsked = requests.length
        return 'continue'
      },
    })

    // #then
    expect(steps).toContainEqual({ name: 'large', bytes: 210_000_000 })
    expect([requestsWhenAsked, finished().contents.files.length]).toEqual([0, 2])
  })

  it('shows nothing more after cancel', async () => {
    // #given
    await addStored('r1', await addExpense('Corner Cafe'))
    const cancel = new AbortController()
    let stepsAtCancel = -1
    respond = () => {
      stepsAtCancel = steps.length
      cancel.abort()
      return new Response('late')
    }

    // #when
    await make({ signal: cancel.signal })

    // #then
    expect(steps).toHaveLength(stepsAtCancel)
  })

  it('says so when something breaks', async () => {
    // #given
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    vi.spyOn(taxExpenses, 'getTaxExpenses').mockRejectedValue(new Error('broken'))

    // #when
    await make()

    // #then
    expect([steps.at(-1), log.mock.calls.length]).toEqual([{ name: 'failed' }, 1])
  })
})
