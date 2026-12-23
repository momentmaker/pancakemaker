import type { Database } from '@pancakemaker/ledger/interface'
import type { ExpenseSnapshot } from './snapshots.js'

/** An edit or, without an "after", a deletion that was undone. */
export interface UndoneChange {
  id: string
  after: ExpenseSnapshot | null
}

interface Charge {
  id: string
  date: string
  amount: number
  description: string | null
  category_id: string
  created_at: string
}

// What a new charge of a series copies from the newest one.
const COPIED_VALUES = ['amount', 'description', 'category_id'] as const

// For any other expense, it is the only one.
function liveChargesOfSeries(tx: Database, id: string): Promise<Charge[]> {
  return tx.query<Charge>(
    `WITH series AS (SELECT COALESCE(source_expense_id, id) AS id FROM expenses WHERE id = ?)
     SELECT id, date, amount, description, category_id, created_at FROM expenses
     WHERE deleted_at IS NULL
       AND (id IN (SELECT id FROM series) OR source_expense_id IN (SELECT id FROM series))
     ORDER BY date`,
    [id],
  )
}

/**
 * Counts the later charges that still have a value from before the undo: one that an edit had
 * set or, when a charge was deleted, that of the charge before it, which the app copied instead.
 */
export async function countLaterCharges(
  tx: Database,
  undone: UndoneChange[],
  startedAt: string,
): Promise<number> {
  const counted = new Set<string>()
  for (const { id, after } of undone) {
    const charges = await liveChargesOfSeries(tx, id)
    const position = charges.findIndex((charge) => charge.id === id)
    const copied = after ?? charges[position - 1]
    if (position === -1 || !copied) continue
    const now = charges[position]
    for (const later of charges.slice(position + 1)) {
      const mayHaveCopied = after !== null || later.created_at >= startedAt
      const hasCopied = COPIED_VALUES.some(
        (field) => later[field] === copied[field] && later[field] !== now[field],
      )
      if (mayHaveCopied && hasCopied) counted.add(later.id)
    }
  }
  return counted.size
}
