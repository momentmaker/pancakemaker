import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { expenseOccurrenceKey, type ExpenseOccurrence } from '@pancakemaker/ledger/expense-key'
import type { Database, DatabaseRow } from '@pancakemaker/ledger/interface'
import { getUnlinkedReceipts } from '@pancakemaker/ledger/receipts'
import {
  generateRecurringExpenses,
  nextMonthlyDate,
} from '@pancakemaker/ledger/recurring-generator'
import { saveNewExpense } from '@pancakemaker/ledger/save-expense'
import type { SyncPullEntry } from '@pancakemaker/ledger/sync-entry'
import { createTestD1 } from '../test-d1.js'
import { createTestR2 } from '../test-r2.js'
import { AiLedger } from './ai-ledger.js'
import { getBatch } from './batches.js'
import { addConnection } from './connections.js'
import {
  anotherDevice,
  applyingEveryEntry,
  firstDevice,
  ledgerRows,
  readWholeLog,
  syncDevice,
  testPerson,
} from './test-device.js'
import {
  isTagOfGoneExpense,
  withoutCrossedCharges,
  withoutKnownDifferences,
} from './test-known-differences.js'
import { trackLastWriter } from './test-last-writer.js'
import { copyAsDatabase, createStorage } from './test-ledger.js'
import { aSecondPasses, onFakeClock, seededRandom } from './test-random.js'
import {
  aiActs,
  aiExpectsFile,
  describeChanges,
  personActs,
  type PersonDevice,
  type PersonDevices,
} from './test-random-steps.js'

const PERSON = testPerson('a')
const CONNECTION = 'connection-a'
const STEPS = 40
// To try others: RANDOM_FROM=401 RANDOM_SEEDS=400 npx vitest run src/ai/random-changes.test.ts
// Each process keeps its databases in memory, so split a few thousand seeds over several.
const FROM = Number(process.env.RANDOM_FROM ?? 1)
const SEEDS = Number(process.env.RANDOM_SEEDS ?? 40)
const DAYS = ['2026-10-20', '2026-11-20', '2026-12-20']

const JPEG = {
  bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0]).buffer,
  contentType: 'image/jpeg',
} as const

const totals = {
  steps: 0,
  undos: 0,
  files: 0,
  receiptChanges: 0,
  seriesChanges: 0,
  inReview: 0,
  comparisons: 0,
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

afterAll(() => {
  if (process.env.RANDOM_SEEDS) console.info(totals)
})

async function addSeries({ db }: { db: Database }): Promise<void> {
  const [place] = await db.query<{ panelId: string; categoryId: string }>(
    `SELECT p.id AS panelId, c.id AS categoryId
     FROM panels p JOIN categories c ON c.route_id = p.route_id
     WHERE p.recurrence_type = 'monthly' ORDER BY c.id LIMIT 1`,
  )
  await saveNewExpense(db, PERSON.id, {
    ...place,
    amount: 1500,
    currency: 'USD',
    date: '2026-07-05',
    description: 'Gym',
    isRecurring: true,
    recurrenceType: 'monthly',
    recurrenceDay: 5,
  })
}

type SeriesField = 'recurrence_end_date' | 'recurrence_day'

/** What the last entry of only this field gave each series: a stop, a move, or their undo. */
function lastSent(log: SyncPullEntry[], field: SeriesField): Map<unknown, unknown> {
  const keys = ['id', field, 'updated_at'].sort().join()
  return new Map(
    log
      .filter(({ table_name, action }) => table_name === 'expenses' && action === 'update')
      .map(({ record_id, payload }) => ({ record_id, sent: JSON.parse(payload) as DatabaseRow }))
      .filter(({ sent }) => Object.keys(sent).sort().join() === keys)
      .map(({ record_id, sent }) => [record_id, sent[field]]),
  )
}

/** Each expense that isn't a generated charge, with its own end and day or those it should have. */
function seriesOf(expenses: DatabaseRow[], log?: SyncPullEntry[]): Record<string, unknown> {
  const [ends, days] = [
    lastSent(log ?? [], 'recurrence_end_date'),
    lastSent(log ?? [], 'recurrence_day'),
  ]
  return Object.fromEntries(
    expenses
      .filter((row) => row.source_expense_id === null)
      .map((row) => [
        row.id,
        {
          end: log ? (ends.get(row.id) ?? null) : row.recurrence_end_date,
          day: days.has(row.id) ? days.get(row.id) : row.recurrence_day,
        },
      ]),
  )
}

function hasOtherDeletedAt({ payload }: SyncPullEntry): boolean {
  const { deleted_at } = JSON.parse(payload) as { deleted_at?: string | null }
  return typeof deleted_at === 'string' && Number.isNaN(Date.parse(deleted_at))
}

/** The live receipts by ID, each as in review or on a live expense. One on neither is lost. */
async function placesOf(db: Database): Promise<Map<string, string>> {
  const live = await db.query<ExpenseOccurrence>('SELECT * FROM expenses WHERE deleted_at IS NULL')
  const keys = new Set(live.map(expenseOccurrenceKey))
  const inReview = new Set((await getUnlinkedReceipts(db)).map(({ id }) => id))
  const receipts = await db.query<{ id: string; expense_key: string }>(
    'SELECT id, expense_key FROM receipts WHERE deleted_at IS NULL ORDER BY id',
  )
  return new Map(
    receipts.map(({ id, expense_key }) => {
      const places = [inReview.has(id) && 'in review', keys.has(expense_key) && 'on its expense']
      return [id, places.filter(Boolean).join(' and ') || 'lost']
    }),
  )
}

/** The series that lost charges for good, because someone deleted their category or panel. */
function seriesWithGoneCharges(log: SyncPullEntry[]): Set<unknown> {
  const expenses = log
    .filter(({ table_name }) => table_name === 'expenses')
    .map(({ record_id, payload }) => ({ id: record_id, sent: JSON.parse(payload) as DatabaseRow }))
  const firstOf = new Map<string, unknown>()
  for (const { id, sent } of expenses) {
    if (sent.source_expense_id) firstOf.set(id, sent.source_expense_id)
  }
  const gone = expenses.filter(({ sent }) => sent.deletedWith)
  return new Set(gone.map(({ id }) => firstOf.get(id) ?? id))
}

/** The months in which a series that still runs has no charge, not even a removed one. */
async function skippedMonths(db: Database, log: SyncPullEntry[]): Promise<string[]> {
  const leftOut = seriesWithGoneCharges(log)
  const rows = await db.query<{ series: string; month: string }>(
    `SELECT first.id AS series, substr(e.date, 1, 7) AS month
     FROM expenses first JOIN panels p ON p.id = first.panel_id AND p.recurrence_type = 'monthly'
     JOIN expenses e ON first.id IN (e.id, e.source_expense_id)
     WHERE first.source_expense_id IS NULL AND first.deleted_at IS NULL
       AND first.recurrence_end_date IS NULL
     GROUP BY 1, 2 ORDER BY 1, 2`,
  )
  return rows
    .filter(({ series, month }, index) => {
      const previous = rows[index - 1]
      if (previous?.series !== series || leftOut.has(series)) return false
      return nextMonthlyDate(`${previous.month}-01`, 1) < `${month}-01`
    })
    .map(({ series, month }) => `${series} before ${month}`)
}

const isLost = ([, place]: [string, string]): boolean =>
  place !== 'in review' && place !== 'on its expense'

async function run(seed: number, steps: string[]): Promise<void> {
  const random = seededRandom(seed)
  const d1 = onFakeClock(createTestD1().db)
  const storage = createStorage()
  const ledger = new AiLedger(
    { storage } as unknown as DurableObjectState,
    { DB: d1, RECEIPTS: createTestR2().bucket } as ConstructorParameters<typeof AiLedger>[1],
  )
  await addConnection(d1, {
    id: CONNECTION,
    userId: PERSON.id,
    clientId: 'client-a',
    clientName: 'Example AI',
    redirectHost: 'ai.example.com',
    access: 'edit',
    now: new Date(),
  })
  const people: PersonDevice[] = []
  const isExpected = isTagOfGoneExpense(
    () => readWholeLog(d1, PERSON),
    () => people,
  )
  let today = DAYS[0]

  // Like the app, which adds the charges that are due after each sync.
  async function sync(device: PersonDevice): Promise<void> {
    await syncDevice(d1, device, isExpected)
    aSecondPasses()
    const added = await generateRecurringExpenses(device.db, today)
    if (added > 0) await syncDevice(d1, device, isExpected)
  }

  const first = await firstDevice(d1, PERSON)
  await addSeries(first)
  const laptop: PersonDevice = { ...first, name: 'laptop', undoLast: null, readBefore: new Map() }
  await sync(laptop)
  const phone: PersonDevice = {
    ...(await anotherDevice(d1, PERSON)),
    name: 'phone',
    undoLast: null,
    readBefore: new Map(),
  }
  const alwaysOnline = await anotherDevice(d1, PERSON)
  people.push(laptop, phone)
  const devices: PersonDevices = { all: people }

  const lastWriter = await trackLastWriter(alwaysOnline.db)
  const syncAlwaysOnline = (): Promise<void> => syncDevice(d1, alwaysOnline, isExpected)

  let lastReceipt: Parameters<typeof aiActs>[0]['lastReceipt'] = null
  const batches: { id: string; canContinue: boolean }[] = []

  const waitingFiles = new Map<string, string>() // the batch that asked for each

  function nextAiTurn(): Parameters<typeof aiActs>[0] {
    const last = batches.at(-1)
    const options =
      last?.canContinue && random.isOneIn(2) ? { batch: last.id } : { summary: 'Tidy October' }
    return { ledger, person: PERSON, connectionId: CONNECTION, options, random, lastReceipt }
  }

  function remember(batch: string): void {
    if (batch !== batches.at(-1)?.id) batches.push({ id: batch, canContinue: true })
  }

  async function aiChanges(): Promise<string | null> {
    const result = await aiActs(nextAiTurn())
    const { batch } = result
    if (batch === null) return null
    remember(batch)
    const receipt = result.changes.find(({ type }) => type === 'receipt')
    if (receipt) {
      totals.receiptChanges += 1
      lastReceipt = { id: receipt.id!, from: receipt.before?.expense_id }
    }
    const isOfSeries = result.changes.some(
      ({ after }) => after && ('repeats_on_day' in after || 'last_charge' in after),
    )
    if (isOfSeries) totals.seriesChanges += 1
    await syncAlwaysOnline()
    await lastWriter.aiWrote(batch)
    return `The AI in ${batch.slice(0, 8)}: ${describeChanges(result)}`
  }

  async function aiExpects(): Promise<string | null> {
    const expected = await aiExpectsFile(nextAiTurn())
    if (!expected) return null
    remember(expected.batch)
    waitingFiles.set(expected.id, expected.batch)
    return `The AI in ${expected.batch.slice(0, 8)} expects the file ${expected.id.slice(0, 13)}`
  }

  async function fileArrives(): Promise<string | null> {
    if (waitingFiles.size === 0) return null
    const [id, batch] = random.pick([...waitingFiles])
    waitingFiles.delete(id)
    const by = random.isOneIn(2) ? CONNECTION : null
    const result = await ledger.receiveReceipt(PERSON, by, id, JPEG)
    if (result.status !== 'refused') totals.files += 1
    await syncAlwaysOnline()
    await lastWriter.aiWrote(batch)
    return `The file ${id.slice(0, 13)} arrives: ${JSON.stringify(result)}`
  }

  async function undo(): Promise<string | null> {
    if (batches.length === 0) return null
    const batch = random.pick(batches)
    if (!(await getBatch(d1, PERSON.id, batch.id, new Date()))?.can_undo) return null
    const { undone, kept, stopped_waiting } = await ledger.undo(PERSON, batch.id)
    if (undone > 0 || stopped_waiting > 0) batch.canContinue = false
    if (kept.length === 0) batches.splice(batches.indexOf(batch), 1)
    totals.undos += 1
    const text = `Undo of ${batch.id.slice(0, 8)}: ${undone} undone, kept ${JSON.stringify(kept)}`
    await syncAlwaysOnline()
    expect(await lastWriter.aiUndid(batch.id, kept), text).toEqual({
      lost: [],
      leftBehind: [],
      wronglyKept: [],
    })
    return text
  }

  async function personDoes(): Promise<string | null> {
    const device = random.pick(devices.all)
    const syncs = random.isOneIn(2)
    if (syncs) await sync(device)
    const does = syncs && random.isOneIn(2) ? null : await personActs(device, random, devices)
    const text = [syncs && 'syncs', does].filter(Boolean).join(', then ') || null
    await syncAlwaysOnline()
    await lastWriter.personWrote()
    return text && `The ${device.name} ${text}`
  }

  function aMonthPasses(): string | null {
    const next = DAYS[DAYS.indexOf(today) + 1]
    if (!next) return null
    today = next
    return `It is ${today}`
  }

  async function compareNow(): Promise<void> {
    await syncAlwaysOnline()
    const log = await readWholeLog(d1, PERSON)
    const rowsOf = async (db: Database): ReturnType<typeof ledgerRows> =>
      withoutKnownDifferences(await ledgerRows(db, log), log)
    await applyingEveryEntry(() => ledger.overview(PERSON), isExpected)
    const rows = await rowsOf(alwaysOnline.db)
    expect(await rowsOf(copyAsDatabase(laptop, storage)), 'Rows of the copy').toEqual(rows)

    const places = [...(await placesOf(alwaysOnline.db))]
    expect(places.filter(isLost), 'Receipts that show nowhere').toEqual([])
    const tray = places.filter(([, place]) => place === 'in review').map(([id]) => id)
    const { receipts } = await ledger.trayReceipts(PERSON, { limit: 100 })
    expect(receipts.map(({ id }) => id).sort(), 'Receipts in review for the AI').toEqual(tray)
    totals.inReview += tray.length

    const { results: files } = await d1
      .prepare('SELECT id, deleted_at IS NOT NULL AS deleted FROM receipt_files ORDER BY id')
      .bind()
      .all<{ id: string; deleted: number }>()
    const removed = new Set(rows.receipts.filter((row) => row.deleted_at).map((row) => row.id))
    const expectedFiles = files.map(({ id }) => ({ id, deleted: removed.has(id) ? 1 : 0 }))
    expect(files, 'Files that will be erased').toEqual(expectedFiles)
    totals.comparisons += 1
  }

  while (steps.length < STEPS) {
    aSecondPasses()
    const turn = random.below(23)
    const step = await applyingEveryEntry(() => {
      if (turn < 6) return aiChanges()
      if (turn < 9) return undo()
      if (turn < 11) return aiExpects()
      if (turn < 13) return fileArrives()
      if (turn < 22) return personDoes()
      return Promise.resolve(aMonthPasses())
    }, isExpected)
    if (step) steps.push(step)
    await compareNow()
  }
  totals.steps += steps.length

  for (let round = 0; round < 4; round++) {
    for (const device of devices.all) await sync(device)
  }
  await syncAlwaysOnline()
  const log = await readWholeLog(d1, PERSON)
  const rowsOf = async (db: Database): ReturnType<typeof ledgerRows> => {
    const rows = withoutCrossedCharges(await ledgerRows(db, log), log, devices.all)
    return withoutKnownDifferences(rows, log)
  }
  const rowsOfCopy = async (): ReturnType<typeof rowsOf> => {
    await applyingEveryEntry(() => ledger.overview(PERSON), isExpected)
    return rowsOf(copyAsDatabase(laptop, storage))
  }
  const newDevice = await anotherDevice(d1, PERSON, isExpected)
  await generateRecurringExpenses(newDevice.db, today)
  const others = {
    phone: () => rowsOf(phone.db),
    'device that was always online': () => rowsOf(alwaysOnline.db),
    'new device': () => rowsOf(newDevice.db),
    copy: rowsOfCopy,
    'rebuilt copy': async () => {
      await storage.deleteAll()
      return rowsOfCopy()
    },
  }
  const expected = await rowsOf(laptop.db)
  for (const { db } of [laptop, phone, alwaysOnline, newDevice]) {
    const { expenses } = await ledgerRows(db, log)
    expect(seriesOf(expenses), 'Ends and days of the series').toEqual(seriesOf(expenses, log))
  }
  for (const { db } of [laptop, phone, alwaysOnline, newDevice]) {
    expect(await skippedMonths(db, log), 'Months that a series skips').toEqual([])
  }
  expect(log.filter(hasOtherDeletedAt), 'Entries whose deleted_at is not a time').toEqual([])
  const places: Record<string, [string, string][]> = {}
  const unsure = new Set<unknown>()
  for (const { db } of [laptop, phone, alwaysOnline, newDevice]) {
    const compared = new Set((await rowsOf(db)).expenses.map(({ id }) => id))
    const all = await db.query<ExpenseOccurrence>('SELECT * FROM expenses')
    for (const row of all) if (!compared.has(row.id)) unsure.add(expenseOccurrenceKey(row))
  }
  const keyOf = new Map(expected.receipts.map(({ id, expense_key }) => [id, expense_key]))
  for (const { name, db } of [
    laptop,
    phone,
    { name: 'device that was always online', db: alwaysOnline.db },
    { name: 'new device', db: newDevice.db },
  ]) {
    const all = [...(await placesOf(db))]
    expect(all.filter(isLost), `Receipts that show nowhere on the ${name}`).toEqual([])
    places[name] = all.filter(([id]) => !unsure.has(keyOf.get(id)))
    expect(places[name], `Places of the receipts on the ${name}`).toEqual(places.laptop)
  }
  for (const [name, rows] of Object.entries(others)) {
    expect(await rows(), `Rows of the ${name}, compared with the laptop`).toEqual(expected)
    totals.comparisons += 1
  }
}

describe('two devices and an AI that change things at random', () => {
  it.each(Array.from({ length: SEEDS }, (_, index) => FROM + index))(
    'have the same rows in the end, and an undo keeps what the person did last (seed %i)',
    async (seed) => {
      const steps: string[] = []
      try {
        await run(seed, steps)
      } catch (error) {
        if (error instanceof Error) {
          error.message = [`Seed ${seed}:`, ...steps, '', error.message].join('\n')
        }
        throw error
      }
    },
  )
})
