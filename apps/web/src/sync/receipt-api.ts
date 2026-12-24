import type { ReceiptContentType, ReceiptScanResponse, ReceiptsConfig } from '@pancakemaker/shared'
import { apiDownload, apiRequest, type ApiResult } from './api-client.js'

export function getReceiptsConfig(): Promise<ApiResult<ReceiptsConfig>> {
  return apiRequest<ReceiptsConfig>('/receipts/config')
}

export function uploadReceiptFile(
  id: string,
  type: ReceiptContentType,
  bytes: ArrayBuffer,
): Promise<ApiResult<{ ok: true }>> {
  return apiRequest(`/receipts/${id}`, {
    method: 'PUT',
    headers: { 'Content-Type': type },
    body: bytes,
  })
}

export function downloadReceiptFile(id: string, signal?: AbortSignal): Promise<ApiResult<Blob>> {
  return apiDownload(`/receipts/${id}/file`, signal)
}

export function scanReceiptFile(
  id: string,
  categories: string[],
): Promise<ApiResult<ReceiptScanResponse>> {
  return apiRequest(`/receipts/${id}/scan`, {
    method: 'POST',
    body: JSON.stringify({ categories }),
  })
}
