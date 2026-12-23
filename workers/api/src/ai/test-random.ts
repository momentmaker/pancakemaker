import { vi } from 'vitest'

export interface Random {
  below: (limit: number) => number
  isOneIn: (count: number) => boolean
  pick: <T>(choices: readonly T[]) => T
}

const START = Date.parse('2026-10-20T10:00:00.000Z')
const HOUR_MS = 60 * 60 * 1000

// Mulberry32, a small generator that gives the same whole numbers for the same seed.
function numbersFrom(seed: number): () => number {
  let state = seed
  return () => {
    state = (state + 0x6d2b79f5) | 0
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state)
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed
    return (mixed ^ (mixed >>> 14)) >>> 0
  }
}

function idFrom(next: () => number): ReturnType<typeof crypto.randomUUID> {
  const hex = Array.from({ length: 4 }, () => next().toString(16).padStart(8, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20)}`
}

/** Takes every ID, time and choice from the seed, until the mocks and timers are restored. */
export function seededRandom(seed: number): Random {
  // The IDs of log entries never go back in time, so a seed starts after the one before it.
  vi.useFakeTimers({ toFake: ['Date'], now: START + seed * HOUR_MS })
  const nextForIds = numbersFrom(seed * 2 + 1)
  vi.spyOn(crypto, 'randomUUID').mockImplementation(() => idFrom(nextForIds))

  const next = numbersFrom(seed * 2)
  const below = (limit: number): number => next() % limit
  return {
    below,
    isOneIn: (count) => below(count) === 0,
    pick: (choices) => choices[below(choices.length)],
  }
}

export function aSecondPasses(): void {
  vi.setSystemTime(Date.now() + 1000)
}

/** The log is stamped with SQLite's own clock, which fake timers don't change. */
export function onFakeClock(db: D1Database): D1Database {
  const withTime = (sql: string): string => sql.replaceAll("'now'", `'${new Date().toISOString()}'`)
  return { ...db, prepare: (sql: string) => db.prepare(withTime(sql)) } as D1Database
}
