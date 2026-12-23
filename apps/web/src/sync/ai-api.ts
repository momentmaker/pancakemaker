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
}

export interface AiCategoryValues {
  name: string
  color: string
  route: RouteType
}

// An expense can be in a batch more than once, so the ID doesn't tell two changes apart.
interface ChangedRecord {
  id: string
  version: null
  undone: boolean
}

export type AiExpenseChange = ChangedRecord & { type: 'expense' } & (
    | { kind: 'added'; before: null; after: AiExpenseValues }
    | { kind: 'changed'; before: AiExpenseValues; after: AiExpenseValues }
    | { kind: 'deleted'; before: AiExpenseValues; after: null }
  )

export type AiCategoryChange = ChangedRecord & {
  type: 'category'
  kind: 'added'
  before: null
  after: AiCategoryValues
}

export type AiChange = AiExpenseChange | AiCategoryChange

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
  type: 'expense' | 'category'
  id: string
  name: string
  reason: string
}

export interface AiUndoResult {
  undone: number
  kept: AiKeptRecord[]
  receipts_erased: number
  later_charges: number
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

export function whatToDo({ status }: { status?: number }): string {
  if (status === undefined) return 'Check your internet connection, then try again.'
  if (status === 401) {
    return 'This device’s sign-in wasn’t accepted. Try again, or sign in again.'
  }
  return 'Try again.'
}
