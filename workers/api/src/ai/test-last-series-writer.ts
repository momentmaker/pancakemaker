import type { Database } from '@pancakemaker/ledger/interface'
import type { UndoFaults } from './test-last-writer.js'
import type { KeptChange } from './undo.js'

interface SeenSeries {
  deleted: number // whether its first charge is
  repeats: string // the day, and the end once it was stopped
}

interface BatchedSeries {
  before: string // the first of its changes
  after: string
  isTouchedByOthers: boolean
}

export interface LastSeriesWriter {
  wrote: (batch?: string) => Promise<void>
  hasChanged: (batch: string, id: string) => boolean
  aiUndid: (batch: string, kept: KeptChange[]) => Promise<UndoFaults>
}

// Also one that was moved to a one-time panel, with the panel it was in.
async function readSeen(db: Database): Promise<Map<string, SeenSeries>> {
  const rows = await db.query<SeenSeries & { id: string }>(
    `SELECT e.id, e.deleted_at IS NOT NULL AS deleted,
            'day ' || COALESCE(e.recurrence_day, CAST(SUBSTR(e.date, 9) AS INTEGER))
              || ' until ' || COALESCE(e.recurrence_end_date, 'later') AS repeats
     FROM expenses e JOIN panels p ON p.id = e.panel_id
     WHERE e.source_expense_id IS NULL AND (
       p.recurrence_type IS NOT NULL OR e.recurrence_day IS NOT NULL
       OR e.recurrence_end_date IS NOT NULL
       OR e.id IN (SELECT source_expense_id FROM expenses)
     )`,
  )
  return new Map(rows.map(({ id, ...series }) => [id, series]))
}

/** Keeps track of who moved or stopped each series last, by the ID of its first charge. */
export async function trackLastSeriesWriter(db: Database): Promise<LastSeriesWriter> {
  let seen = new Map<string, SeenSeries>()
  const written = new Map<string, { value: string; by: string }[]>() // 'person' or a batch
  const batches = new Map<string, Map<string, BatchedSeries>>()

  function batchOf(id: string): Map<string, BatchedSeries> {
    const batch = batches.get(id) ?? new Map<string, BatchedSeries>()
    batches.set(id, batch)
    return batch
  }

  function touch(id: string, byBatch?: string): void {
    for (const [batchId, series] of batches) {
      const batched = series.get(id)
      if (batched && batchId !== byBatch) batched.isTouchedByOthers = true
    }
  }

  async function wrote(batch?: string): Promise<void> {
    const now = await readSeen(db)
    for (const [id, { repeats }] of now) {
      const was = seen.get(id)?.repeats
      if (was === repeats) continue
      written.set(id, [...(written.get(id) ?? []), { value: repeats, by: batch ?? 'person' }])
      touch(id, batch)
      if (!batch || was === undefined) continue
      const batched = batchOf(batch).get(id) ?? { before: was, isTouchedByOthers: false }
      batchOf(batch).set(id, { ...batched, after: repeats })
    }
    seen = now
  }

  // When it was set back to exactly what the batch had left, an undo can't tell.
  function mayChange(id: string, batch: string): boolean {
    const { value, by } = written.get(id)!.at(-1)!
    const batched = batchOf(batch).get(id)
    return by === batch || (batched?.isTouchedByOthers === true && batched.after === value)
  }

  async function aiUndid(batch: string, allKept: KeptChange[]): Promise<UndoFaults> {
    const now = await readSeen(db)
    const kept = allKept.filter(
      ({ id, reason }) =>
        reason === 'Its series was changed later' ||
        (reason === 'It was deleted later' && batchOf(batch).has(id)),
    )
    const keptIds = new Set(kept.map(({ id }) => id))
    const changed = [...now].filter(([id, { repeats }]) => seen.get(id)?.repeats !== repeats)
    const faults: UndoFaults = {
      lost: changed
        .filter(([id]) => !mayChange(id, batch))
        .map(([id, { repeats }]) => `series ${id}: ${seen.get(id)?.repeats} -> ${repeats}`),
      leftBehind: [...batchOf(batch)]
        .filter(([id, { isTouchedByOthers }]) => !isTouchedByOthers && !keptIds.has(id))
        .filter(([id, { before }]) => now.has(id) && now.get(id)!.repeats !== before)
        .map(([id, { before }]) => `series ${id} should be ${before}`),
      wronglyKept: kept
        .filter(({ id, reason }) => {
          const isDeleted = now.get(id)?.deleted !== 0
          if (reason === 'It was deleted later') return !isDeleted
          return isDeleted || batchOf(batch).get(id)?.isTouchedByOthers !== true
        })
        .map(({ id, reason }) => `series ${id}: ${reason}`),
    }
    for (const id of batchOf(batch).keys()) if (!keptIds.has(id)) batchOf(batch).delete(id)
    for (const [id, { repeats }] of changed) {
      touch(id, batch)
      const values = written.get(id)!
      const last = values.map(({ value }) => value).lastIndexOf(repeats)
      written.set(
        id,
        last === -1 ? [...values, { value: repeats, by: batch }] : values.slice(0, last + 1),
      )
    }
    seen = now
    return faults
  }

  await wrote()
  return { wrote, hasChanged: (batch, id) => batchOf(batch).has(id), aiUndid }
}
