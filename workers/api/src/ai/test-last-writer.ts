import type { Database } from '@pancakemaker/ledger/interface'

type Writer = 'person' | 'ai'

interface SeenExpense {
  deleted: number
  amount: number
  description: string | null
  date: string
  category_id: string
  panel_id: string
  tags: string | null
}

type Field = keyof SeenExpense
type Values = Record<Field, { value: unknown; by: Writer }[]> // the last one is the current one

const FIELDS_OF_DELETED: Field[] = ['deleted', 'amount', 'description', 'date']
// A deleted expense can still move with its series or its category, which nobody sees.
const FIELDS: Field[] = [...FIELDS_OF_DELETED, 'category_id', 'panel_id', 'tags']

const comparedFields = (expense: SeenExpense): Field[] =>
  expense.deleted ? FIELDS_OF_DELETED : FIELDS

const isSame = (a: SeenExpense, b: SeenExpense): boolean =>
  a.deleted === b.deleted && comparedFields(a).every((field) => a[field] === b[field])

async function readExpenses(db: Database): Promise<Map<string, SeenExpense>> {
  const rows = await db.query<SeenExpense & { id: string }>(
    `SELECT e.id, e.deleted_at IS NOT NULL AS deleted, e.amount, e.description, e.date,
            e.category_id, e.panel_id,
            (SELECT GROUP_CONCAT(name) FROM (
               SELECT DISTINCT LOWER(t.name) AS name FROM expense_tags et
               JOIN tags t ON t.id = et.tag_id WHERE et.expense_id = e.id ORDER BY 1)) AS tags
     FROM expenses e`,
  )
  return new Map(rows.map(({ id, ...expense }) => [id, expense]))
}

export interface UndoFaults {
  lost: string[] // what the person wrote last, and the undo changed or removed
  leftBehind: string[] // what only this batch had changed, and the undo didn't put back
}

export interface LastWriter {
  personWrote: () => Promise<void>
  aiWrote: (batch: string) => Promise<void>
  aiUndid: (batch: string, keptIds: string[]) => Promise<UndoFaults>
}

interface BatchedExpense {
  before: SeenExpense | undefined
  left: SeenExpense[] // after each call that changed it
  isTouchedByOthers: boolean
}

/**
 * Keeps track of who wrote each value of an expense last. It only looks at the rows of a device
 * that gets every change, and knows nothing of what the undo itself compares.
 */
export async function trackLastWriter(db: Database): Promise<LastWriter> {
  let expenses = new Map<string, SeenExpense>()
  const written = new Map<string, Values>()
  const batches = new Map<string, Map<string, BatchedExpense>>()

  function touch(id: string, byBatch?: string): void {
    for (const [batch, changed] of batches) {
      const expense = changed.get(id)
      if (expense && batch !== byBatch) expense.isTouchedByOthers = true
    }
  }

  function addToBatch(batch: string, id: string, expense: SeenExpense): void {
    const changed = batches.get(batch) ?? new Map<string, BatchedExpense>()
    const known = changed.get(id) ?? {
      before: expenses.get(id),
      left: [],
      isTouchedByOthers: false,
    }
    known.left.push(expense)
    batches.set(batch, changed.set(id, known))
  }

  async function wrote(by: Writer, batch?: string): Promise<void> {
    const now = await readExpenses(db)
    for (const [id, expense] of now) {
      const was = expenses.get(id)
      const changed = FIELDS.filter((field) => !was || was[field] !== expense[field])
      if (changed.length === 0) continue
      const values = was
        ? written.get(id)!
        : (Object.fromEntries(FIELDS.map((field) => [field, []])) as unknown as Values)
      written.set(id, values)
      for (const field of changed) values[field].push({ value: expense[field], by })
      touch(id, batch)
      if (batch) addToBatch(batch, id, expense)
    }
    for (const id of expenses.keys()) if (!now.has(id)) touch(id)
    expenses = now
  }

  // A value that comes back belongs to whoever wrote it.
  function goBack(values: Values, expense: SeenExpense): void {
    for (const field of FIELDS) {
      const last = values[field].map(({ value }) => value).lastIndexOf(expense[field])
      if (last === -1) values[field].push({ value: expense[field], by: 'ai' })
      else values[field].length = last + 1
    }
  }

  function lostValues(id: string, now: SeenExpense | undefined, left: SeenExpense[]): string[] {
    const was = expenses.get(id)!
    const values = written.get(id)!
    const isPersons = (field: Field): boolean => values[field].at(-1)!.by === 'person'
    if (!now && was.deleted && isPersons('deleted')) return []
    // When the person set an expense back to exactly what the AI had, an undo can't tell.
    const lastLeft = left.filter(({ deleted }) => deleted === was.deleted).at(-1)
    if (lastLeft && isSame(lastLeft, was)) return []

    const isRemoved = !now || now.deleted > was.deleted
    return comparedFields(was)
      .filter((field) => (isRemoved || now[field] !== was[field]) && isPersons(field))
      .map((field) => `${id} ${field}: ${was[field]} -> ${isRemoved ? 'removed' : now[field]}`)
  }

  async function aiUndid(batch: string, keptIds: string[]): Promise<UndoFaults> {
    const now = await readExpenses(db)
    const changed = batches.get(batch) ?? new Map<string, BatchedExpense>()
    const lost = [...expenses.keys()].flatMap((id) =>
      lostValues(id, now.get(id), changed.get(id)?.left ?? []),
    )
    const leftBehind = [...changed]
      .filter(([id, { isTouchedByOthers }]) => !isTouchedByOthers && !keptIds.includes(id))
      .filter(([id, { before }]) => {
        const expense = now.get(id)
        if (!before || before.deleted) return expense?.deleted === 0
        return !expense || !isSame(before, expense)
      })
      .map(
        ([id, { before }]) =>
          `${id} should be ${before?.deleted === 0 ? JSON.stringify(before) : 'deleted'}`,
      )

    for (const [id, was] of expenses) {
      const expense = now.get(id)
      if (expense && FIELDS.every((field) => expense[field] === was[field])) continue
      touch(id, batch)
      if (!expense) continue
      goBack(written.get(id)!, expense)
      const left = changed.get(id)?.left
      if (left) left.length = left.findIndex((state) => isSame(state, expense)) + 1
    }
    expenses = now
    return { lost, leftBehind }
  }

  await wrote('person')
  return {
    personWrote: () => wrote('person'),
    aiWrote: (batch) => wrote('ai', batch),
    aiUndid,
  }
}
