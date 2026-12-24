import type { ReceiptContentType } from '@pancakemaker/shared'

const EXTENSIONS: Record<ReceiptContentType, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'application/pdf': 'pdf',
}
// Keeps a whole name under 255 bytes, the limit on macOS and Linux, in any script.
const MAX_CHARACTERS = 50
// The semicolon is allowed in names, but separates paths in the Receipts column.
const REFUSED = /[<>:"/\\|?*;]/g
const TURNS_TEXT_AROUND = /[\u200E\u200F\u202A-\u202E\u2066-\u2069]/g
const RESERVED_ON_WINDOWS = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i

function safeName(text: string): string {
  const name = Array.from(
    text
      .normalize('NFC')
      .replace(TURNS_TEXT_AROUND, '')
      .replace(/[\p{Cc}\p{Cs}\s]+/gu, ' ')
      .replace(REFUSED, '-')
      .trim(),
  )
    .slice(0, MAX_CHARACTERS)
    .join('')
    .replace(/^[-.\s]+|[-.\s]+$/g, '')
  return RESERVED_ON_WINDOWS.test(name) ? `_${name}` : name
}

// To macOS, names are also the same when one has ß for ss or ﬁ for fi.
const foldCase = (path: string): string => path.toUpperCase().toLowerCase()

/** `taken` holds the paths given out before, in one case, and gets this one. */
export function receiptPath(
  receipt: {
    category: string
    date: string
    title: string
    amount: number
    currency: string
    contentType: ReceiptContentType
  },
  homeCurrency: string,
  taken: Set<string>,
): string {
  const folder = safeName(receipt.category) || 'Other'
  const title = safeName(receipt.title) || 'Receipt'
  const amount = (receipt.amount / 100).toFixed(2)
  const currency = receipt.currency === homeCurrency ? '' : ` ${receipt.currency}`
  const path = `receipts/${folder}/${receipt.date} ${title} ${amount}${currency}`
  const extension = EXTENSIONS[receipt.contentType]

  let candidate = `${path}.${extension}`
  for (let n = 2; taken.has(foldCase(candidate)); n++) candidate = `${path} (${n}).${extension}`
  taken.add(foldCase(candidate))
  return candidate
}

/** '2026' when it covers all of that year, and null otherwise. */
export function wholeYear({ from, to }: { from: string; to: string }): string | null {
  const year = from.slice(0, 4)
  return from === `${year}-01-01` && to === `${year}-12-31` ? year : null
}

export function packFileName(period: { from: string; to: string }): string {
  return `pancakemaker-tax-${wholeYear(period) ?? `${period.from}-to-${period.to}`}.zip`
}
