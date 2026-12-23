import type { Database } from './interface.js'
import { logSyncEntry, type ExpenseRow, type PanelRow } from './queries.js'
import { localDateString } from './month.js'
import { unlinkReceiptsFromExpenses } from './receipts.js'

const MAX_STORED_RECURRENCE_DAY = 28

// A series on the 29th-31st lands on the last day of any month that is too short.
function dateInMonth(year: number, monthIndex: number, day: number): Date {
  const firstOfMonth = new Date(Date.UTC(year, monthIndex, 1))
  const lastDay = new Date(
    Date.UTC(firstOfMonth.getUTCFullYear(), firstOfMonth.getUTCMonth() + 1, 0),
  ).getUTCDate()
  return new Date(
    Date.UTC(firstOfMonth.getUTCFullYear(), firstOfMonth.getUTCMonth(), Math.min(day, lastDay)),
  )
}

export function calculateMissingDates(
  recurrenceType: 'monthly' | 'annual',
  recurrenceDay: number,
  startDate: string,
  lastGenerated: string | null,
  today: string,
): string[] {
  const dates: string[] = []
  const todayDate = new Date(today + 'T00:00:00Z')

  const cursor = lastGenerated
    ? new Date(lastGenerated + 'T00:00:00Z')
    : new Date(startDate + 'T00:00:00Z')

  if (!lastGenerated) {
    const startD = new Date(startDate + 'T00:00:00Z')
    if (startD <= todayDate) {
      dates.push(startDate)
    }
  }

  const startMonth = new Date(startDate + 'T00:00:00Z').getUTCMonth()

  while (true) {
    const next =
      recurrenceType === 'monthly'
        ? dateInMonth(cursor.getUTCFullYear(), cursor.getUTCMonth() + 1, recurrenceDay)
        : dateInMonth(cursor.getUTCFullYear() + 1, startMonth, recurrenceDay)

    if (next > todayDate) break

    const dateStr = next.toISOString().split('T')[0]
    dates.push(dateStr)
    cursor.setTime(next.getTime())
  }

  return dates
}

function dayBefore(date: string): string {
  const d = new Date(date + 'T00:00:00Z')
  d.setUTCDate(d.getUTCDate() - 1)
  return d.toISOString().split('T')[0]
}

// Every device generates its own copies, so a copy's id must be derived from
// its series and date for a delete or edit synced from one device to land on
// the same row on another.
export async function recurringCopyId(originalId: string, date: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(`${originalId}:${date}`),
  )
  const hex = Array.from(new Uint8Array(digest).slice(0, 16), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('')
  const variant = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16)
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    '5' + hex.slice(13, 16),
    variant + hex.slice(17, 20),
    hex.slice(20, 32),
  ].join('-')
}

function latestLiveOccurrence(original: ExpenseRow, copies: ExpenseRow[]): ExpenseRow {
  return copies
    .filter((c) => c.deleted_at === null)
    .reduce((latest, c) => (c.date > latest.date ? c : latest), original)
}

async function logGeneratedExpense(db: Database, userId: string, id: string): Promise<void> {
  const [row] = await db.query<ExpenseRow>('SELECT * FROM expenses WHERE id = ?', [id])
  await logSyncEntry(db, userId, 'expenses', id, 'create', { ...row, generated: true })
}

// A series stopped on another device leaves this device's own copies behind; their ids may
// predate deterministic ids, so match by date. They go even when the first expense of the
// series was deleted too, or a device that joins later would show them.
async function removeChargesPastEnd(
  db: Database,
  original: Pick<ExpenseRow, 'id' | 'recurrence_end_date'>,
): Promise<ExpenseRow[]> {
  const { id, recurrence_end_date: endDate } = original
  if (endDate === null) return []
  const pastEnd = await db.query<ExpenseRow>(
    'SELECT * FROM expenses WHERE source_expense_id = ? AND date > ? AND deleted_at IS NULL',
    [id, endDate],
  )
  if (pastEnd.length === 0) return []
  const timestamp = new Date().toISOString()
  await db.execute(
    'UPDATE expenses SET deleted_at = ?, updated_at = ? WHERE source_expense_id = ? AND date > ? AND deleted_at IS NULL',
    [timestamp, timestamp, id, endDate],
  )
  return pastEnd
}

// For a copy that never generates charges. It removes the same ones the generator does, but
// logs nothing: the devices log what happens to their receipts.
export async function removeChargesOfStoppedSeries(db: Database): Promise<void> {
  const stopped = await db.query<Pick<ExpenseRow, 'id' | 'recurrence_end_date'>>(
    `SELECT e.id, e.recurrence_end_date FROM expenses e JOIN panels p ON p.id = e.panel_id
     WHERE p.recurrence_type IS NOT NULL AND e.source_expense_id IS NULL
       AND e.recurrence_end_date IS NOT NULL`,
  )
  for (const original of stopped) await removeChargesPastEnd(db, original)
}

export async function generateRecurringExpenses(
  db: Database,
  today: string = localDateString(),
): Promise<number> {
  const recurringPanels = await db.query<PanelRow>(
    'SELECT * FROM panels WHERE recurrence_type IS NOT NULL',
  )
  if (recurringPanels.length === 0) return 0

  let generated = 0

  await db.transaction(async (db) => {
    for (const panel of recurringPanels) {
      const recurrenceType = panel.recurrence_type as 'monthly' | 'annual'
      const [route] = await db.query<{ user_id: string }>(
        'SELECT user_id FROM routes WHERE id = ?',
        [panel.route_id],
      )

      const originals = await db.query<ExpenseRow>(
        'SELECT * FROM expenses WHERE panel_id = ? AND source_expense_id IS NULL',
        [panel.id],
      )

      for (const original of originals) {
        const removed = await removeChargesPastEnd(db, original)
        if (removed.length > 0) await unlinkReceiptsFromExpenses(db, route.user_id, removed)
        if (original.deleted_at !== null) continue

        const endDate = original.recurrence_end_date
        const recurrenceDay =
          original.recurrence_day ?? new Date(original.date + 'T00:00:00Z').getUTCDate()

        // Deleted copies are included so a month the user removed counts as
        // already generated and is not recreated.
        const copies = await db.query<ExpenseRow>(
          'SELECT * FROM expenses WHERE source_expense_id = ?',
          [original.id],
        )
        const existingSet = new Set(copies.map((c) => c.date))
        const lastGenerated = copies.length > 0 ? [...existingSet].sort().pop()! : null

        const missing = calculateMissingDates(
          recurrenceType,
          recurrenceDay,
          original.date,
          lastGenerated,
          today,
        ).filter(
          (d) => d !== original.date && !existingSet.has(d) && (endDate === null || d <= endDate),
        )
        if (missing.length === 0) continue

        const template = latestLiveOccurrence(original, copies)

        for (const date of missing) {
          const id = await recurringCopyId(original.id, date)
          const timestamp = new Date().toISOString()
          await db.execute(
            `INSERT INTO expenses (id, panel_id, category_id, amount, currency, description, date, is_recurring, recurrence_type, recurrence_day, source_expense_id, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?)`,
            [
              id,
              original.panel_id,
              template.category_id,
              template.amount,
              template.currency,
              template.description,
              date,
              recurrenceType,
              recurrenceDay <= MAX_STORED_RECURRENCE_DAY ? recurrenceDay : null,
              original.id,
              timestamp,
              timestamp,
            ],
          )
          await logGeneratedExpense(db, route.user_id, id)
          generated++
        }
      }
    }
  })

  return generated
}

export interface StopRecurringResult {
  original: ExpenseRow
  deletedIds: string[]
  previousEndDate: string | null
}

export async function stopRecurringFrom(
  db: Database,
  copy: ExpenseRow,
): Promise<StopRecurringResult> {
  if (!copy.source_expense_id) {
    throw new Error(`Expense ${copy.id} is not a generated recurring copy`)
  }
  const originalId = copy.source_expense_id
  const originals = await db.query<ExpenseRow>('SELECT * FROM expenses WHERE id = ?', [originalId])
  if (!originals[0]) {
    throw new Error(`Original expense ${originalId} for recurring copy ${copy.id} not found`)
  }
  const toDelete = await db.query<{ id: string }>(
    'SELECT id FROM expenses WHERE source_expense_id = ? AND date >= ? AND deleted_at IS NULL',
    [originalId, copy.date],
  )
  const endDate = dayBefore(copy.date)
  const timestamp = new Date().toISOString()

  await db.transaction(async (db) => {
    await db.execute('UPDATE expenses SET recurrence_end_date = ?, updated_at = ? WHERE id = ?', [
      endDate,
      timestamp,
      originalId,
    ])
    for (const { id } of toDelete) {
      await db.execute('UPDATE expenses SET deleted_at = ?, updated_at = ? WHERE id = ?', [
        timestamp,
        timestamp,
        id,
      ])
    }
  })

  return {
    original: { ...originals[0], recurrence_end_date: endDate, updated_at: timestamp },
    deletedIds: toDelete.map((r) => r.id),
    previousEndDate: originals[0].recurrence_end_date,
  }
}

export interface UndoStopRecurringResult {
  original: ExpenseRow
  restoredIds: string[]
}

export async function undoStopRecurring(
  db: Database,
  stopped: StopRecurringResult,
): Promise<UndoStopRecurringResult> {
  const timestamp = new Date().toISOString()

  await db.transaction(async (db) => {
    await db.execute('UPDATE expenses SET recurrence_end_date = ?, updated_at = ? WHERE id = ?', [
      stopped.previousEndDate,
      timestamp,
      stopped.original.id,
    ])
    for (const id of stopped.deletedIds) {
      await db.execute('UPDATE expenses SET deleted_at = NULL, updated_at = ? WHERE id = ?', [
        timestamp,
        id,
      ])
    }
  })

  return {
    original: {
      ...stopped.original,
      recurrence_end_date: stopped.previousEndDate,
      updated_at: timestamp,
    },
    restoredIds: stopped.deletedIds,
  }
}
