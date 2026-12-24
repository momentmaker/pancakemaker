import { getExportRows, type ExportRange, type ExportRow } from '@pancakemaker/ledger/queries'
import type { Database } from '@pancakemaker/ledger/interface'
import { localDateString } from '@pancakemaker/ledger/month'

export const CSV_HEADERS = [
  'Date',
  'Amount',
  'Currency',
  'Category',
  'Panel',
  'Type',
  'Description',
  'Tags',
]

function escapeCSVField(value: string): string {
  if (/[,;"\r\n\t]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`
  }
  return value
}

export function escapeCSVText(value: string): string {
  // A leading tab inside a quoted cell keeps formula-like text as text in Excel.
  return escapeCSVField(/^\s*[=+\-@＝＋－＠]/u.test(value) ? `\t${value}` : value)
}

export function formatCSV(rows: ExportRow[]): string {
  const lines = [CSV_HEADERS.join(',')]
  for (const row of rows) {
    lines.push(
      [
        row.date,
        (row.amount / 100).toFixed(2),
        row.currency,
        escapeCSVText(row.category),
        escapeCSVText(row.panel),
        row.route_type,
        escapeCSVText(row.description),
        escapeCSVField(row.tags),
      ].join(','),
    )
  }
  return lines.join('\n')
}

export function formatJSON(rows: ExportRow[]): string {
  const data = rows.map((row) => ({
    date: row.date,
    amount: row.amount / 100,
    currency: row.currency,
    category: row.category,
    panel: row.panel,
    type: row.route_type,
    description: row.description,
    tags: row.tags ? row.tags.split(' ').map((t) => t.slice(1)) : [],
  }))
  return JSON.stringify(data, null, 2)
}

const REVOKE_AFTER_MS = 60_000

export function downloadFile(content: string | Blob, filename: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  a.click()
  // A browser can still be reading a large file well after the click.
  setTimeout(() => URL.revokeObjectURL(url), REVOKE_AFTER_MS)
}

// Query, format, and download in one shot — the single export path shared by
// the Settings buttons and the command palette.
export async function exportData(
  db: Database,
  userId: string,
  format: 'csv' | 'json',
  range: ExportRange = {},
): Promise<void> {
  const rows = await getExportRows(db, userId, range)
  const date = localDateString()
  if (format === 'csv') {
    downloadFile(formatCSV(rows), `pancakemaker-${date}.csv`, 'text/csv')
  } else {
    downloadFile(formatJSON(rows), `pancakemaker-${date}.json`, 'application/json')
  }
}
