import { expect, it } from 'vitest'
import { waitingReceipts, type WaitingReceipt } from './waiting-receipts.js'

const receipt = (id: string, userId: string): WaitingReceipt => ({
  id,
  userId,
  expenseKey: null,
  contentType: 'image/jpeg',
  bytes: new Uint8Array([1, 2, 3]).buffer,
  createdAt: `2026-01-0${id}T00:00:00.000Z`,
})

it('lists only one account’s files, oldest first, with their bytes', async () => {
  // #given
  await waitingReceipts.put(receipt('2', 'user-1'))
  await waitingReceipts.put(receipt('1', 'user-1'))
  await waitingReceipts.put(receipt('3', 'user-2'))

  // #when
  const files = await waitingReceipts.list('user-1')

  // #then
  expect(files.map((f) => f.id)).toEqual(['1', '2'])
  expect(new Uint8Array(files[0].bytes)).toEqual(new Uint8Array([1, 2, 3]))
})
