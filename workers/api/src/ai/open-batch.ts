/** One connection's batch, as something is about to be saved in it. */
export interface OpenBatch {
  id: string
  userId: string
  connectionId: string
}

// Null unless the batch is of this person and connection and can still grow. The columns that take
// it refuse null, so the whole save fails.
export const OPEN_BATCH_ID = `(SELECT id FROM ai_batches
  WHERE id = ? AND user_id = ? AND connection_id = ? AND undone_at IS NULL)`

export const openBatchValues = ({ id, userId, connectionId }: OpenBatch): string[] => [
  id,
  userId,
  connectionId,
]
