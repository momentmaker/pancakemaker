import { getBatch, listChanges, type BatchView } from './batches.js'
import type { Change, ChangeView } from './snapshots.js'

export interface ActivityChange extends ChangeView {
  undone: boolean
}

export interface BatchActivity {
  batch: BatchView
  changes: ActivityChange[]
  next_cursor: string | null
}

/** A batch of this person with one page of its changes. */
export async function readBatchActivity(
  db: D1Database,
  userId: string,
  id: string,
  page: { cursor?: string; limit?: number; now: Date },
  view: (change: Change) => ChangeView,
): Promise<BatchActivity | null> {
  const batch = await getBatch(db, userId, id, page.now)
  if (!batch) return null
  const { changes, next_cursor } = await listChanges(db, userId, id, page)
  return {
    batch,
    changes: changes.map((change) => ({ ...view(change), undone: change.undone })),
    next_cursor,
  }
}
