import { vi } from 'vitest'
import { createTestDatabase } from '../db/test-db.js'
import { runMigrations } from '../db/migrations.js'
import { seedDefaultData } from '../db/seed.js'
import type { Database } from '../db/interface.js'
import { reconcileAfterAuth } from './reconcile.js'
import { createSyncEngine } from './sync-engine.js'
import { installFakeSyncServer, type FakeSyncServer } from './test-sync-server.js'
import { storeToken } from './api-client.js'

export const USER = { id: 'server-user-id', email: 'real@email.com', baseCurrency: 'USD' }

export interface Device {
  db: Database
  storage: Record<string, string>
}

export function nextMoment(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 5))
}

// Each device keeps its own sync cursor, so its stored values are swapped in around its work.
export async function on<T>(device: Device, work: () => Promise<T>): Promise<T> {
  localStorage.clear()
  for (const [key, value] of Object.entries(device.storage)) localStorage.setItem(key, value)
  const result = await work()
  device.storage = Object.fromEntries(
    Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)!).map((key) => [
      key,
      localStorage.getItem(key)!,
    ]),
  )
  return result
}

export async function sync(device: Device): Promise<void> {
  await on(device, async () => {
    const engine = createSyncEngine(device.db)
    await engine.sync(true)
    engine.stop()
  })
}

export async function localDevice(): Promise<Device> {
  const device: Device = { db: createTestDatabase(), storage: {} }
  await runMigrations(device.db)
  await seedDefaultData(device.db, 'local@pancakemaker.app', 'USD')
  return device
}

export async function signIn(device: Device): Promise<void> {
  await on(device, async () => {
    storeToken('test-token')
    await reconcileAfterAuth(device.db, USER)
  })
  await sync(device)
}

export async function signedInDevice(): Promise<Device> {
  const device = await localDevice()
  await signIn(device)
  return device
}

export function setUpFakeServer(): FakeSyncServer {
  localStorage.clear()
  vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(true)
  vi.spyOn(console, 'log').mockImplementation(() => {})
  return installFakeSyncServer()
}
