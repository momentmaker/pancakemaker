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

// The app copies the newest charge. So when one of these was there before the batch, those after
// it copied that one instead, unless the batch had deleted it.
function addedFromUndone(
  later: Charge[],
  startedAt: string,
  putBack: ReadonlySet<string>,
): Charge[] {
  const added: Charge[] = []
  for (const charge of later) {
    if (charge.created_at >= startedAt) added.push(charge)
    else if (!putBack.has(charge.id)) break
  }
  return added
}

/**
 * Counts the charges the app added since the batch started that still have a value from before
 * the undo: one that an edit had set or, when a charge was deleted, that of the charge before
 * it, which the app copied instead. They can have copied it through a charge between them.
 */
export async function countLaterCharges(
  tx: Database,
  undone: UndoneChange[],
  startedAt: string,
): Promise<number> {
  const counted = new Set<string>()
  const putBack = new Set(undone.filter(({ after }) => after === null).map(({ id }) => id))
  for (const { id, after } of undone) {
    const charges = await liveChargesOfSeries(tx, id)
    const position = charges.findIndex((charge) => charge.id === id)
    const copied = after ?? charges[position - 1]
    if (position === -1 || !copied) continue
    const now = charges[position]
    for (const later of addedFromUndone(charges.slice(position + 1), startedAt, putBack)) {
      const hasCopied = COPIED_VALUES.some(
        (field) => later[field] === copied[field] && later[field] !== now[field],
      )
      if (hasCopied) counted.add(later.id)
    }
  }
  return counted.size
}
