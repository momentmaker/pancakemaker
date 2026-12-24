import { vi, type Mock } from 'vitest'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { createTestD1 } from '../test-d1.js'
import { createTestR2, type TestR2 } from '../test-r2.js'
import { AiLedger } from './ai-ledger.js'
import { saveChanges } from './batches.js'
import { addConnection, type AiAccess } from './connections.js'
import { serveMcp, type AiProps } from './mcp-handler.js'
import type { AiBindings } from './setup.js'
import type { Change, ExpenseSnapshot } from './snapshots.js'
import { createStorage } from './test-ledger.js'

export const JWT_SECRET = 'test-secret-key-for-testing'
export const API_URL = 'https://api.example.com'

type CopyMethod =
  | 'overview'
  | 'search'
  | 'totals'
  | 'trayReceipts'
  | 'receipt'
  | 'addExpenses'
  | 'updateExpenses'
  | 'deleteExpenses'
  | 'updateRecurring'
  | 'createCategory'
  | 'expectReceipts'
  | 'linkReceipt'
  | 'removeReceipt'
  | 'receiveReceipt'
  | 'waitingReceipts'
  | 'undo'
  | 'undoOwn'
export type FakeCopy = Record<CopyMethod, Mock>

export interface TestAi {
  env: AiBindings
  db: D1Database
  r2: TestR2
  /** The fake server copy of one person's expenses. */
  copyOf(userId: string): FakeCopy
}

function fakeCopy(): FakeCopy {
  return {
    overview: vi.fn(),
    search: vi.fn(),
    totals: vi.fn(),
    trayReceipts: vi.fn(),
    receipt: vi.fn(async () => null),
    addExpenses: vi.fn(),
    updateExpenses: vi.fn(),
    deleteExpenses: vi.fn(),
    updateRecurring: vi.fn(),
    createCategory: vi.fn(),
    expectReceipts: vi.fn(),
    linkReceipt: vi.fn(),
    removeReceipt: vi.fn(),
    receiveReceipt: vi.fn(),
    waitingReceipts: vi.fn(async () => null),
    undo: vi.fn(),
    undoOwn: vi.fn(),
  }
}

export function createTestAi(): TestAi {
  const { db } = createTestD1()
  const r2 = createTestR2()
  const copies = new Map<string, FakeCopy>()
  const copyOf = (userId: string): FakeCopy => {
    const copy = copies.get(userId) ?? fakeCopy()
    copies.set(userId, copy)
    return copy
  }
  const env: AiBindings = {
    DB: db,
    RECEIPTS: r2.bucket,
    JWT_SECRET,
    API_URL,
    APP_URL: 'https://app.example.com',
    ENVIRONMENT: 'test',
    OAUTH_KV: {} as KVNamespace,
    AI_LEDGER: {
      idFromName: (name: string) => name,
      get: (name: string) => copyOf(name),
    } as unknown as DurableObjectNamespace<AiLedger>,
  }
  return { env, db, r2, copyOf }
}

/** Gives each person a real server copy instead of a fake one. */
export function useRealCopies(env: AiBindings): void {
  const copies = new Map<string, AiLedger>()
  const copyOf = (name: string): AiLedger => {
    const state = { storage: createStorage() } as unknown as DurableObjectState
    const copy = copies.get(name) ?? new AiLedger(state, env)
    copies.set(name, copy)
    return copy
  }
  env.AI_LEDGER = {
    idFromName: (name: string) => name,
    get: copyOf,
  } as unknown as DurableObjectNamespace<AiLedger>
}

export async function addPerson(db: D1Database, id: string): Promise<void> {
  const at = '2026-01-01T00:00:00.000Z'
  await db
    .prepare('INSERT INTO users (id, email, created_at, updated_at) VALUES (?, ?, ?, ?)')
    .bind(id, `${id}@example.com`, at, at)
    .run()
}

export async function addTestConnection(
  db: D1Database,
  userId: string,
  id: string,
  { clientId = `client-of-${id}`, access = 'read' }: { clientId?: string; access?: AiAccess } = {},
): Promise<AiProps> {
  await addConnection(db, {
    id,
    userId,
    clientId,
    clientName: 'Example AI',
    redirectHost: 'ai.example.com',
    access,
    now: new Date(),
  })
  return { userId, connectionId: id }
}

export const COFFEE: ExpenseSnapshot = {
  date: '2026-10-05',
  amount: 450,
  currency: 'USD',
  description: 'Coffee at Corner Cafe',
  category_id: 'category-1',
  category: 'Food',
  panel_id: 'panel-1',
  panel: 'Daily',
  route: 'personal',
  tags: ['work'],
  receipts: [],
}

/** Stores a batch as an earlier save by this connection would have. */
export async function addTestBatch(
  db: D1Database,
  { userId, connectionId }: AiProps,
  id: string,
  changes: Change[],
  now = new Date(),
): Promise<void> {
  await saveChanges(db, {
    userId,
    cursor: '',
    entries: [],
    now,
    batch: { id, connectionId, summary: 'Tidy October' },
    changes,
  })
}

export async function addFile(
  { db, r2 }: TestAi,
  userId: string,
  id: string,
  contentType: string,
  bytes: Uint8Array,
): Promise<void> {
  await db
    .prepare(
      'INSERT INTO receipt_files (id, user_id, content_type, byte_size, created_at) VALUES (?, ?, ?, ?, ?)',
    )
    .bind(id, userId, contentType, bytes.byteLength, '2026-01-01T00:00:00.000Z')
    .run()
  r2.objects.set(`${userId}/${id}`, bytes.slice().buffer as ArrayBuffer)
}

export async function connectClient(env: AiBindings, props: AiProps): Promise<Client> {
  const client = new Client({ name: 'Example AI', version: '1.0.0' })
  await client.connect(
    new StreamableHTTPClientTransport(new URL(`${API_URL}/mcp`), {
      fetch: (url, init) => serveMcp(new Request(url, init), env, props),
    }),
  )
  return client
}
