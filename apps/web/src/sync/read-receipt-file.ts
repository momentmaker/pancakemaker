import type { ApiResult } from './api-client'
import { downloadReceiptFile } from './receipt-api'
import type { WaitingReceipt } from './waiting-receipts'

/** From this device while the file waits to upload, and otherwise from the server. */
export async function readReceiptFile(
  id: string,
  waiting: WaitingReceipt | undefined,
): Promise<ApiResult<Blob>> {
  if (!waiting) return downloadReceiptFile(id)
  return { success: true, data: new Blob([waiting.bytes], { type: waiting.contentType }) }
}
