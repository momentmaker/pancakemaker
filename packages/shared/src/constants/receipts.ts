export const RECEIPT_CONTENT_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/pdf',
] as const
export type ReceiptContentType = (typeof RECEIPT_CONTENT_TYPES)[number]

export const MAX_RECEIPT_BYTES = 5 * 1024 * 1024

export const RECEIPT_SCAN_FIELDS = [
  'vendor',
  'date',
  'total',
  'currency',
  'sales_tax',
  'description',
] as const
export type ReceiptScanField = (typeof RECEIPT_SCAN_FIELDS)[number]

export interface ReceiptScan {
  vendor: string | null
  date: string | null
  total: string | null
  currency: string | null
  sales_tax: string | null
  description: string | null
  category: string | null
  unclear: ReceiptScanField[]
}

export type ReceiptScanResponse = { status: 'done'; scan: ReceiptScan } | { status: 'unreadable' }

export interface ReceiptsConfig {
  receipts: boolean
  scanning: boolean
  limits: { scansPerMonth: number; storageBytes: number; fileBytes: number }
  usage: { scansThisMonth: number; storageBytes: number }
  // Missing in a config that a device saved before there was one.
  inboxAddress?: string | null
}
