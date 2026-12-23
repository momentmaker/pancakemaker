import type { Database } from '@pancakemaker/ledger/interface'
import type { LogEntry } from '../lib/sync-log.js'

/** Works out a change and what it logs, then leaves the copy as it was. */
export async function planChanges<T>(
  db: Database,
  work: (tx: Database) => Promise<T>,
): Promise<{ result: T; entries: LogEntry[] }> {
  let planned: { result: T; entries: LogEntry[] } | undefined
  // A transaction is only rolled back when it fails.
  const rollback = new Error('Rolled back on purpose')
  try {
    await db.transaction(async (tx) => {
      await tx.execute('DELETE FROM sync_log')
      const result = await work(tx)
      const entries = await tx.query<LogEntry>(
        `SELECT id, table_name, record_id, action, payload, local_timestamp
         FROM sync_log ORDER BY id`,
      )
      planned = { result, entries }
      throw rollback
    })
  } catch (error) {
    if (error !== rollback) throw error
  }
  return planned!
}
