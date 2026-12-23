import { MAX_RECEIPT_BYTES, type ReceiptContentType } from '@pancakemaker/shared'
import type { Bindings } from '../types.js'
import {
  detectContentType,
  findFile,
  receiptKey,
  receiptLimits,
  storageUsed,
  type ReceiptFile,
} from './receipt-files.js'

export interface FileToStore {
  userId: string
  id: string
  bytes: ArrayBuffer
  contentType: ReceiptContentType
}

export interface FileRefusal {
  status: 409 | 413 | 415
  body: { error: string; code: string; used?: number; limit?: number }
}

const TOO_LARGE: FileRefusal = {
  status: 413,
  body: { error: 'Files can be up to 5 MB', code: 'too_large' },
}
const WRONG_TYPE: FileRefusal = {
  status: 415,
  body: { error: 'Use a JPEG, PNG, WebP or PDF file', code: 'wrong_type' },
}
const ID_TAKEN: FileRefusal = {
  status: 409,
  body: { error: 'This receipt ID is already used', code: 'id_taken' },
}

function megabytes(bytes: number): string {
  return `${Math.round(bytes / 1024 / 1024).toLocaleString('en-US')} MB`
}

/** With null as the declared type, only the bytes count: an AI's upload often declares a wrong one. */
export async function readReceiptBody(
  request: Request,
  declaredType: string | null | undefined,
): Promise<{ bytes: ArrayBuffer; contentType: ReceiptContentType } | FileRefusal> {
  if (Number(request.headers.get('Content-Length') ?? 0) > MAX_RECEIPT_BYTES) return TOO_LARGE
  const bytes = await request.arrayBuffer()
  if (bytes.byteLength > MAX_RECEIPT_BYTES) return TOO_LARGE
  const contentType = detectContentType(new Uint8Array(bytes))
  if (!contentType) return WRONG_TYPE
  if (declaredType !== null && declaredType !== contentType) return WRONG_TYPE
  return { bytes, contentType }
}

const KEEP_EARLIER = 'NOTHING'
// Clearing deleted_at keeps the daily job from erasing the row of a file that's in use again.
const REPLACE_EARLIER = `UPDATE SET
    content_type = excluded.content_type, byte_size = excluded.byte_size, deleted_at = NULL
  WHERE receipt_files.user_id = excluded.user_id`

// Undo is never refused, so removed files are capped here too, at twice the limit.
async function saveRow(env: Bindings, file: FileToStore, replace: boolean): Promise<boolean> {
  const { userId, id, contentType } = file
  const byteSize = file.bytes.byteLength
  const { storageBytes } = receiptLimits(env)
  const saved = await env.DB.prepare(
    `INSERT INTO receipt_files (id, user_id, content_type, byte_size, created_at)
     SELECT ?, ?, ?, ?, ?
     WHERE (SELECT COALESCE(SUM(byte_size), 0) FROM receipt_files
            WHERE user_id = ? AND id <> ? AND deleted_at IS NULL) + ? <= ?
       AND (SELECT COALESCE(SUM(byte_size), 0) FROM receipt_files
            WHERE user_id = ? AND id <> ?) + ? <= ?
     ON CONFLICT(id) DO ${replace ? REPLACE_EARLIER : KEEP_EARLIER}
     RETURNING id`,
  )
    .bind(
      id,
      userId,
      contentType,
      byteSize,
      new Date().toISOString(),
      userId,
      id,
      byteSize,
      storageBytes,
      userId,
      id,
      byteSize,
      2 * storageBytes,
    )
    .first<{ id: string }>()
  return saved !== null
}

async function storageFull(
  env: Bindings,
  file: FileToStore,
  earlier: ReceiptFile | null,
): Promise<FileRefusal> {
  const { storageBytes } = receiptLimits(env)
  const used = await storageUsed(env.DB, file.userId)
  const freed = earlier?.deleted_at === null ? earlier.byte_size : 0
  const error =
    used - freed + file.bytes.byteLength > storageBytes
      ? `Receipt storage is full. ${megabytes(used)} of ${megabytes(storageBytes)} is used`
      : 'Receipt storage is full for now. Removed files count until they’re erased after 30 days'
  return { status: 413, body: { error, code: 'storage_full', used, limit: storageBytes } }
}

async function claimRow(
  env: Bindings,
  file: FileToStore,
  replace: boolean,
): Promise<FileRefusal | null> {
  let row = replace ? null : await findFile(env.DB, file.id)
  if (!row) {
    if (await saveRow(env, file, replace)) return null
    row = await findFile(env.DB, file.id)
  }
  if (row && row.user_id !== file.userId) return ID_TAKEN
  if (!row || replace) return storageFull(env, file, row)
  const isSameFile =
    row.content_type === file.contentType && row.byte_size === file.bytes.byteLength
  return isSameFile ? null : ID_TAKEN
}

/**
 * The row is saved before the bytes, because a file without a row is never erased.
 * "replace" is only for a file whose receipt doesn't exist yet. Calls with it for one ID must not
 * overlap, or the row of one file could end up with the bytes of the other. After a thrown error
 * the file has to be sent again before its receipt is created, for the same reason.
 */
export async function storeReceiptFile(
  env: Bindings,
  file: FileToStore,
  { replace = false }: { replace?: boolean } = {},
): Promise<FileRefusal | null> {
  const bucket = env.RECEIPTS!
  const refusal = await claimRow(env, file, replace)
  if (refusal) return refusal

  const key = receiptKey(file.userId, file.id)
  if (!replace && (await bucket.head(key))) return null
  await bucket.put(key, file.bytes, { httpMetadata: { contentType: file.contentType } })
  return null
}
