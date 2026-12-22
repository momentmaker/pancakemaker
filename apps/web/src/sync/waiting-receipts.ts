import type { ReceiptContentType } from '@pancakemaker/shared'

export interface WaitingReceipt {
  id: string
  userId: string
  expenseKey: string | null
  contentType: ReceiptContentType
  bytes: ArrayBuffer
  createdAt: string
  problem?: string
}

export interface WaitingReceipts {
  get(id: string): Promise<WaitingReceipt | undefined>
  list(userId: string): Promise<WaitingReceipt[]>
  put(receipt: WaitingReceipt): Promise<void>
  remove(id: string): Promise<void>
}

const DATABASE = 'pancakemaker-receipts'
const STORE = 'waiting'

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1)
    request.onupgradeneeded = () => {
      request.result.createObjectStore(STORE, { keyPath: 'id' })
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

async function run<T>(
  mode: IDBTransactionMode,
  action: (store: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  const database = await open()
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = database.transaction(STORE, mode)
      const request = action(transaction.objectStore(STORE))
      transaction.oncomplete = () => resolve(request.result)
      transaction.onerror = () => reject(transaction.error)
      transaction.onabort = () => reject(transaction.error)
    })
  } finally {
    database.close()
  }
}

// Bytes, not Blobs: Safari has lost Blobs stored in IndexedDB.
export const waitingReceipts: WaitingReceipts = {
  get: (id) => run<WaitingReceipt | undefined>('readonly', (store) => store.get(id)),
  async list(userId) {
    const all = await run<WaitingReceipt[]>('readonly', (store) => store.getAll())
    return all
      .filter((receipt) => receipt.userId === userId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
  },
  async put(receipt) {
    await run('readwrite', (store) => store.put(receipt))
  },
  async remove(id) {
    await run('readwrite', (store) => store.delete(id))
  },
}
