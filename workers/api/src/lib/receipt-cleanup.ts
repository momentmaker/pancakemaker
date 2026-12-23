import type { Bindings } from '../types.js'
import { receiptKey } from './receipt-files.js'

export const KEEP_DELETED_MS = 30 * 24 * 60 * 60 * 1000
const BATCH = 500

export async function eraseDeletedReceipts(env: Bindings, now: Date): Promise<number> {
  if (!env.RECEIPTS) return 0
  const cutoff = new Date(now.getTime() - KEEP_DELETED_MS).toISOString()
  const { results } = await env.DB.prepare(
    `SELECT id, user_id FROM receipt_files WHERE deleted_at < ? ORDER BY deleted_at LIMIT ${BATCH}`,
  )
    .bind(cutoff)
    .all<{ id: string; user_id: string }>()
  if (results.length === 0) return 0

  await env.RECEIPTS.delete(results.map((file) => receiptKey(file.user_id, file.id)))
  await env.DB.prepare(
    'DELETE FROM receipt_files WHERE deleted_at < ? AND id IN (SELECT value FROM json_each(?))',
  )
    .bind(cutoff, JSON.stringify(results.map((file) => file.id)))
    .run()
  return results.length
}
