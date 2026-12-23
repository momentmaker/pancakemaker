import type { ReceiptContentType } from '@pancakemaker/shared'
import type { Bindings } from '../types.js'

export interface ReceiptLimits {
  scansPerUserMonth: number
  scansPerSiteDay: number
  storageBytes: number
}

export interface ReceiptFile {
  user_id: string
  content_type: ReceiptContentType
  byte_size: number
  deleted_at: string | null
}

function limit(value: string | undefined, fallback: number): number {
  const parsed = Number(value)
  return value?.trim() && Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback
}

export function receiptLimits(env: Bindings): ReceiptLimits {
  return {
    scansPerUserMonth: Math.floor(limit(env.RECEIPT_SCANS_PER_USER_MONTH, 100)),
    scansPerSiteDay: Math.floor(limit(env.RECEIPT_SCANS_PER_DAY, 500)),
    storageBytes: Math.floor(limit(env.RECEIPT_STORAGE_MB, 1024) * 1024 * 1024),
  }
}

export function receiptKey(userId: string, id: string): string {
  return `${userId}/${id}`
}

export function findFile(db: D1Database, id: string): Promise<ReceiptFile | null> {
  return db
    .prepare('SELECT user_id, content_type, byte_size, deleted_at FROM receipt_files WHERE id = ?')
    .bind(id)
    .first<ReceiptFile>()
}

/** The file, if this person added it and hasn't removed it. */
export async function findKeptFile(
  db: D1Database,
  userId: string,
  id: string,
): Promise<ReceiptFile | null> {
  const file = await findFile(db, id)
  return file?.user_id === userId && file.deleted_at === null ? file : null
}

export function receiptFileResponse(
  file: ReceiptFile,
  body: ReadableStream,
  headers: Record<string, string>,
): Response {
  return new Response(body, {
    headers: {
      'Content-Type': file.content_type,
      'Content-Length': String(file.byte_size),
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      ...headers,
    },
  })
}

function startsWith(bytes: Uint8Array, signature: readonly number[], offset = 0): boolean {
  return signature.every((byte, i) => bytes[offset + i] === byte)
}

export function detectContentType(bytes: Uint8Array): ReceiptContentType | null {
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return 'image/jpeg'
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png'
  if (startsWith(bytes, [0x52, 0x49, 0x46, 0x46]) && startsWith(bytes, [0x57, 0x45, 0x42, 0x50], 8))
    return 'image/webp'
  if (startsWith(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d])) return 'application/pdf'
  return null
}

/** How full a person's receipt storage is, as an AI is told. */
export async function receiptStorage(
  env: Bindings,
  userId: string,
): Promise<{ used_bytes: number; left_bytes: number }> {
  const used = await storageUsed(env.DB, userId)
  return { used_bytes: used, left_bytes: Math.max(0, receiptLimits(env).storageBytes - used) }
}

export async function storageUsed(db: D1Database, userId: string): Promise<number> {
  const row = await db
    .prepare(
      'SELECT COALESCE(SUM(byte_size), 0) AS used FROM receipt_files WHERE user_id = ? AND deleted_at IS NULL',
    )
    .bind(userId)
    .first<{ used: number }>()
  return row?.used ?? 0
}
