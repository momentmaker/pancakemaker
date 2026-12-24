import type { Database } from '@pancakemaker/ledger/interface'
import { DAY_OF_SERIES, EXTRA_CHARGES } from '@pancakemaker/ledger/series-rules'
import type { ExpenseSnapshot } from './snapshots.js'

/** An edit or, without an "after", a deletion that was undone. */
export interface UndoneChange {
  id: string
  after: ExpenseSnapshot | null
}

/** A move of a series to another day that was undone, by the ID of its first charge. */
export interface UndoneMove {
  id: string
  movedTo: number
}

interface Charge {
  id: string
  date: string
  amount: number
  description: string | null
  category_id: string
  created_at: string
  updated_at: string
}

// What a new charge of a series copies from the newest one.
const COPIED_VALUES = ['amount', 'description', 'category_id'] as const

// For any other expense, it is the only one.
function liveChargesOfSeries(tx: Database, id: string): Promise<Charge[]> {
  return tx.query<Charge>(
    `WITH series AS (SELECT COALESCE(source_expense_id, id) AS id FROM expenses WHERE id = ?)
     SELECT id, date, amount, description, category_id, created_at, updated_at FROM expenses
     WHERE deleted_at IS NULL
       AND (id IN (SELECT id FROM series) OR source_expense_id IN (SELECT id FROM series))
     ORDER BY date`,
    [id],
  )
}

async function chargesOnUndoneDays(
  tx: Database,
  moves: UndoneMove[],
  startedAt: string,
): Promise<string[]> {
  const rows = await tx.query<{ id: string }>(
    `SELECT e.id FROM json_each(?) move
     JOIN expenses e ON e.source_expense_id = json_extract(move.value, '$.id')
       AND e.recurrence_day = json_extract(move.value, '$.movedTo')
     JOIN expenses original ON original.id = e.source_expense_id
     WHERE e.deleted_at IS NULL AND e.created_at >= ?
       AND ${DAY_OF_SERIES} IS NOT e.recurrence_day AND e.id NOT IN (${EXTRA_CHARGES})`,
    [JSON.stringify(moves), startedAt],
  )
  return rows.map((row) => row.id)
}

/**
 * Counts the charges the app added since the batch started that still have a value from before
 * the undo: one that an edit had set or, when a charge was deleted, that of the charge before
 * it, which the app copied instead. They can have copied it through a charge between them. Those
 * on a day that their series had moved to count too.
 */
export async function countLaterCharges(
  tx: Database,
  undone: UndoneChange[],
  moves: UndoneMove[],
  startedAt: string,
): Promise<number> {
  const counted = new Set(await chargesOnUndoneDays(tx, moves, startedAt))
  for (const { id, after } of undone) {
    const charges = await liveChargesOfSeries(tx, id)
    const position = charges.findIndex((charge) => charge.id === id)
    const copied = after ?? charges[position - 1]
    if (position === -1 || !copied) continue
    const now = charges[position]
    const later = charges.slice(position + 1)
    const earlierThanBatch = later.filter((charge) => charge.created_at < startedAt)
    // One that nothing touched since then was live all along, so the app copied it or a newer one.
    if (earlierThanBatch.some((charge) => charge.updated_at < startedAt)) continue
    // Any other may have been deleted for a while. Without that, the app would have copied it.
    const newest = earlierThanBatch.at(-1) ?? now
    for (const charge of later.filter(({ created_at }) => created_at >= startedAt)) {
      const needsCorrection = COPIED_VALUES.some(
        (field) =>
          charge[field] === copied[field] &&
          charge[field] !== now[field] &&
          charge[field] !== newest[field],
      )
      if (needsCorrection) counted.add(charge.id)
    }
  }
  return counted.size
}
