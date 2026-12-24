import { beforeEach, describe, expect, it } from 'vitest'
import type { Database } from './interface.js'
import { runMigrations } from './migrations.js'
import { createReceipt, getReceipt, newReceiptRow, type NewReceipt } from './receipts.js'
import { createTestDatabase } from './test-db.js'

const ADDED_AT = '2026-12-24T10:00:00.000Z'
const NOW = '2026-12-24T10:05:00.000Z'

const PLAIN: NewReceipt = {
  id: 'receipt-1',
  expenseKey: null,
  contentType: 'application/pdf',
  byteSize: 8,
  addedAt: ADDED_AT,
}
const DETAILED: NewReceipt = {
  ...PLAIN,
  details: {
    vendor: 'Corner Cafe',
    receipt_date: '2026-12-23',
    total: 450,
    currency: 'USD',
    description: 'Your receipt',
    scan_status: 'done',
  },
}

describe('newReceiptRow', () => {
  it('has a value for every column', () => {
    expect(newReceiptRow(PLAIN, NOW)).toEqual({
      id: 'receipt-1',
      expense_key: null,
      content_type: 'application/pdf',
      byte_size: 8,
      vendor: null,
      receipt_date: null,
      total: null,
      currency: null,
      sales_tax: null,
      description: null,
      category_hint: null,
      unclear: '[]',
      scan_status: 'none',
      created_at: ADDED_AT,
      updated_at: NOW,
      deleted_at: null,
    })
  })

  it('has the details that are known', () => {
    expect(newReceiptRow(DETAILED, NOW)).toMatchObject(DETAILED.details!)
  })

  it('counts from now if nobody says when the file was added', () => {
    expect(newReceiptRow({ ...PLAIN, addedAt: undefined }, NOW).created_at).toBe(NOW)
  })
})

describe('createReceipt', () => {
  let db: Database

  beforeEach(async () => {
    db = createTestDatabase()
    await runMigrations(db)
  })

  it.each([
    ['without details', PLAIN],
    ['with details', DETAILED],
  ])('stores that row and tells other devices the same, %s', async (_, input) => {
    await createReceipt(db, 'user-1', input)

    const stored = (await getReceipt(db, input.id))!
    const [entry] = await db.query<{ payload: string }>('SELECT payload FROM sync_log')
    const expected = newReceiptRow(input, stored.updated_at)
    expect([stored, JSON.parse(entry.payload)]).toEqual([expected, expected])
  })
})
