import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import type { Database } from '@pancakemaker/ledger/interface'
import {
  generateRecurringExpenses,
  removeChargesOfStoppedSeries,
} from '@pancakemaker/ledger/recurring-generator'
import { saveNewExpense } from '@pancakemaker/ledger/save-expense'
import { createTestD1 } from '../test-d1.js'
import { AiLedger } from './ai-ledger.js'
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
import { withoutKnownDifferences } from './test-known-differences.js'
import { trackLastWriter } from './test-last-writer.js'
import { createStorage } from './test-ledger.js'
import { aSecondPasses, onFakeClock, seededRandom } from './test-random.js'
import {
  aiActs,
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
// The tags of an expense that went for good with its category can come after it.
const EXPECTED_FAILURES = ['expense_tags create']

const totals = { steps: 0, undos: 0, comparisons: 0 }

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

async function run(seed: number, steps: string[]): Promise<void> {
  const random = seededRandom(seed)
  const d1 = onFakeClock(createTestD1().db)
  const storage = createStorage()
  const ledger = new AiLedger(
    { storage } as unknown as DurableObjectState,
    { DB: d1 } as ConstructorParameters<typeof AiLedger>[1],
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
  let today = DAYS[0]

  // Like the app, which adds the charges that are due after each sync.
  async function sync(device: PersonDevice): Promise<void> {
    await syncDevice(d1, device, EXPECTED_FAILURES)
    aSecondPasses()
    const added = await generateRecurringExpenses(device.db, today)
    if (added > 0) await syncDevice(d1, device, EXPECTED_FAILURES)
  }

  const first = await firstDevice(d1, PERSON)
  await addSeries(first)
  const laptop: PersonDevice = { ...first, name: 'laptop', undoLast: null }
  await sync(laptop)
  const phone = { ...(await anotherDevice(d1, PERSON)), name: 'phone', undoLast: null }
  const devices: PersonDevices = {
    all: [laptop, phone],
    syncAll: async () => {
      for (const device of [laptop, phone, laptop, phone]) await sync(device)
    },
  }

  const alwaysOnline = await anotherDevice(d1, PERSON)
  const lastWriter = await trackLastWriter(alwaysOnline.db)
  async function syncAlwaysOnline(): Promise<void> {
    await syncDevice(d1, alwaysOnline, EXPECTED_FAILURES)
    await removeChargesOfStoppedSeries(alwaysOnline.db)
  }

  const batches: { id: string; canContinue: boolean }[] = []

  async function aiChanges(): Promise<string | null> {
    const last = batches.at(-1)
    const options =
      last?.canContinue && random.isOneIn(2) ? { batch: last.id } : { summary: 'Tidy October' }
    const result = await aiActs(ledger, PERSON, CONNECTION, options, random)
    const { batch } = result
    if (batch === null) return null
    if (batch !== last?.id) batches.push({ id: batch, canContinue: true })
    await syncAlwaysOnline()
    await lastWriter.aiWrote(batch)
    return `The AI in ${batch.slice(0, 8)}: ${describeChanges(result)}`
  }

  async function undo(): Promise<string | null> {
    if (batches.length === 0) return null
    const batch = random.pick(batches)
    const { undone, kept } = await ledger.undo(PERSON, batch.id)
    if (undone > 0) batch.canContinue = false
    if (kept.length === 0) batches.splice(batches.indexOf(batch), 1)
    totals.undos += 1
    const text = `Undo of ${batch.id.slice(0, 8)}: ${undone} undone, kept ${JSON.stringify(kept)}`
    await syncAlwaysOnline()
    const keptIds = kept.map(({ id }) => id)
    expect(await lastWriter.aiUndid(batch.id, keptIds), text).toEqual({ lost: [], leftBehind: [] })
    return text
  }

  async function personDoes(): Promise<string | null> {
    const device = random.pick(devices.all)
    let text: string | null = 'syncs'
    if (random.isOneIn(4)) await sync(device)
    else text = await personActs(device, random, devices)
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

  while (steps.length < STEPS) {
    aSecondPasses()
    const turn = random.below(20)
    const step = await applyingEveryEntry(() => {
      if (turn < 6) return aiChanges()
      if (turn < 9) return undo()
      if (turn < 19) return personDoes()
      return Promise.resolve(aMonthPasses())
    }, EXPECTED_FAILURES)
    if (step) steps.push(step)
  }
  totals.steps += steps.length

  await devices.syncAll()
  await devices.syncAll()
  await syncAlwaysOnline()
  const log = await readWholeLog(d1, PERSON)
  const rowsOf = async (db: Database): Promise<Awaited<ReturnType<typeof ledgerRows>>> =>
    withoutKnownDifferences(await ledgerRows(db, log), log)
  const rowsOfCopy = async (): ReturnType<typeof rowsOf> => {
    await applyingEveryEntry(() => ledger.overview(PERSON), EXPECTED_FAILURES)
    const query = async <T>(sql: string): Promise<T[]> => storage.sql.exec(sql).toArray() as T[]
    return rowsOf({ ...laptop.db, query })
  }
  const newDevice = await anotherDevice(d1, PERSON, EXPECTED_FAILURES)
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
