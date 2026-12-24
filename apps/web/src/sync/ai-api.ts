import type { ReceiptContentType } from '@pancakemaker/shared'
import { apiRequest, type ApiResult } from './api-client.js'

export interface AiConnection {
  id: string
  client_name: string
  redirect_host: string
  access: 'read' | 'edit'
  created_at: string
  last_used_at: string | null
}

export interface AiConnections {
  address: string
  connections: AiConnection[]
}

export const AI_OFF = 'ai_off'

export function getAiConnections(): Promise<ApiResult<AiConnections>> {
  return apiRequest<AiConnections>('/ai/connections')
}

export function disconnectAi(id: string): Promise<ApiResult<{ ok: true }>> {
  return apiRequest(`/ai/connections/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

export interface AiBatch {
  id: string
  app: string
  summary: string
  created_at: string
  undone_at: string | null
  changes: number
  not_undone: number
  can_undo: boolean
  /** An older server leaves it out. */
  waiting_receipts?: number
}

/** The first undo sets the time, also when it kept every change and only ended the waiting. */
export const onlyStoppedWaiting = (batch: AiBatch): boolean =>
  batch.undone_at !== null && batch.not_undone === batch.changes

export function whatWasUndone(batch: AiBatch): 'none' | 'some' | 'all' {
  if (batch.undone_at === null || onlyStoppedWaiting(batch)) return 'none'
  return batch.not_undone > 0 ? 'some' : 'all'
}

type RouteType = 'personal' | 'business'

export interface AiExpenseValues {
  date: string
  amount: string
  currency: string
  description: string | null
  category_id: string
  category: string
  panel_id: string
  panel: string
  route: RouteType
  tags: string[]
  receipts: string[]
  // Only in a change to a recurring series.
  repeats_on_day?: number
  last_charge?: string | null
}

export interface AiCategoryValues {
  name: string
  color: string
  route: RouteType
}

/** Without an expense ID, the receipt was in Receipts to review. */
export interface AiReceiptValues {
  expense_id: string | null
  expense: string | null
  vendor: string | null
  date: string | null
  total: string | null
  currency: string | null
}

// An expense can be in a batch more than once, so the ID doesn't tell two changes apart.
interface ChangedRecord {
  id: string
  version: null
  undone: boolean
}

type BeforeAndAfter<Values> =
  | { kind: 'added'; before: null; after: Values }
  | { kind: 'changed'; before: Values; after: Values }
  | { kind: 'deleted'; before: Values; after: null }

export type AiExpenseChange = ChangedRecord & { type: 'expense' } & BeforeAndAfter<AiExpenseValues>

export type AiReceiptChange = ChangedRecord & { type: 'receipt' } & BeforeAndAfter<AiReceiptValues>

export type AiCategoryChange = ChangedRecord & {
  type: 'category'
  kind: 'added'
  before: null
  after: AiCategoryValues
}

export type AiChange = AiExpenseChange | AiCategoryChange | AiReceiptChange

export interface AiBatchPage {
  batches: AiBatch[]
  next_cursor: string | null
}

export interface AiChangePage {
  batch: AiBatch
  changes: AiChange[]
  next_cursor: string | null
}

export interface AiKeptRecord {
  type: 'expense' | 'category' | 'receipt'
  id: string
  /** A receipt without a vendor is called `receipt`. */
  name: string
  reason: string
}

export interface AiUndoResult {
  undone: number
  kept: AiKeptRecord[]
  receipts_erased: number
  later_charges: number
  /** The files it no longer waits for. An older server leaves it out. */
  stopped_waiting?: number
}

/**
 * A receipt file that an AI said belongs to an expense. The vendor, date, total and currency are
 * what the AI read on it.
 */
export interface ExpectedReceipt {
  id: string
  file_name: string
  vendor: string | null
  date: string | null
  total: string | null
  currency: string | null
  /** Null when it was deleted. */
  expense: {
    date: string
    amount: string
    currency: string
    description: string | null
    category: string
    receipts: number
  } | null
}

export interface ExpectedReceipts {
  batch: AiBatch
  waiting: ExpectedReceipt[]
}

export interface ReceivedReceipt {
  status: 'attached' | 'in_tray'
}

/** Asks the server for the account on screen. Null means that the answer isn't for this screen. */
export type AskAi = <T>(call: () => Promise<ApiResult<T>>) => Promise<ApiResult<T> | null>

const withCursor = (path: string, cursor?: string): string =>
  cursor ? `${path}?cursor=${encodeURIComponent(cursor)}` : path

const batchPath = (id: string): string => `/ai/activity/${encodeURIComponent(id)}`

export function getAiBatches(cursor?: string): Promise<ApiResult<AiBatchPage>> {
  return apiRequest(withCursor('/ai/activity', cursor))
}

export function getAiChanges(batchId: string, cursor?: string): Promise<ApiResult<AiChangePage>> {
  return apiRequest(withCursor(batchPath(batchId), cursor))
}

export function undoAiBatch(id: string): Promise<ApiResult<AiUndoResult>> {
  return apiRequest(`${batchPath(id)}/undo`, { method: 'POST' })
}

export function getExpectedReceipts(batchId: string): Promise<ApiResult<ExpectedReceipts>> {
  return apiRequest(`/ai/expected/${encodeURIComponent(batchId)}`)
}

export function uploadExpectedFile(
  id: string,
  type: ReceiptContentType,
  bytes: ArrayBuffer,
): Promise<ApiResult<ReceivedReceipt>> {
  return apiRequest(`/ai/expected/${encodeURIComponent(id)}/file`, {
    method: 'PUT',
    headers: { 'Content-Type': type },
    body: bytes,
  })
}

export function whatToDo({ status }: { status?: number }): string {
  if (status === undefined) return 'Check your internet connection, then try again.'
  if (status === 401) {
    return 'This device’s sign-in wasn’t accepted. Try again, or sign in again.'
  }
  return 'Try again.'
}
