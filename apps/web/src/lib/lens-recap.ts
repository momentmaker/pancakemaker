import type { LensExpenseRow } from '@pancakemaker/ledger/lenses'

function addAmount(totals: Map<string, number>, currency: string, amount: number) {
  totals.set(currency, (totals.get(currency) ?? 0) + amount)
}

function formatAmounts(totals: Map<string, number>) {
  return [...totals]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([currency, amount]) => `${currency} ${(amount / 100).toFixed(2)}`)
    .join(' · ')
}

export function formatLensRecap(
  title: string,
  rows: LensExpenseRow[],
  options: { daily: boolean; largest: boolean },
): string {
  const totals = new Map<string, number>()
  const largest = new Map<string, number>()
  const days = new Map<string, Map<string, number>>()
  for (const row of rows) {
    addAmount(totals, row.currency, row.amount)
    if (row.amount > (largest.get(row.currency) ?? 0)) largest.set(row.currency, row.amount)
    let day = days.get(row.date)
    if (!day) {
      day = new Map()
      days.set(row.date, day)
    }
    addAmount(day, row.currency, row.amount)
  }
  const dates = [...days.keys()].sort()
  if (dates.length === 0) return title.trim()
  const last = dates[dates.length - 1]
  const range = dates[0] === last ? last : `${dates[0]} to ${last}`
  const lines = [title.trim() || 'Trip recap', range, '', `Total · ${formatAmounts(totals)}`]
  if (options.largest && largest.size > 0)
    lines.push(
      `Largest expense${largest.size > 1 ? ' in each currency' : ''} · ${formatAmounts(largest)}`,
    )
  if (options.daily) {
    lines.push('', 'Daily totals')
    for (const date of dates) lines.push(`${date} · ${formatAmounts(days.get(date)!)}`)
  }
  return lines.join('\n')
}

export async function makeRecapCard(text: string): Promise<Blob> {
  const canvas = document.createElement('canvas')
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Couldn’t render the card.')
  const width = 960
  const margin = 52
  const maxLineWidth = width - margin * 2
  let y = margin
  const lines: { text: string; font: string; color: string; y: number }[] = []

  for (const [index, line] of text.split('\n').entries()) {
    if (!line) {
      y += 22
      continue
    }
    const title = index === 0
    const heading = line.startsWith('Total ·') || line === 'Daily totals'
    const font = title ? '700 44px system-ui' : heading ? '600 30px system-ui' : '26px system-ui'
    const color = title ? '#00ffcc' : heading ? '#f2f2ff' : '#c1bed4'
    context.font = font
    let buffer = ''
    // Wrap even a long unbroken title or a list of many currencies.
    for (const character of line) {
      if (buffer && context.measureText(buffer + character).width > maxLineWidth) {
        lines.push({ text: buffer.trimEnd(), font, color, y })
        y += title ? 58 : 40
        buffer = ''
      }
      buffer += character
    }
    if (buffer.trim()) lines.push({ text: buffer.trim(), font, color, y })
    y += title ? 58 : 40
    if (y + margin > 7800)
      throw new Error('This recap is too long for one card. Copy the recap or download it as text.')
  }

  canvas.width = width
  canvas.height = y + margin
  context.fillStyle = '#10101a'
  context.fillRect(0, 0, canvas.width, canvas.height)
  const accent = context.createLinearGradient(0, 0, width, 0)
  accent.addColorStop(0, '#00ffcc')
  accent.addColorStop(1, '#c084fc')
  context.fillStyle = accent
  context.fillRect(0, 0, width, 8)
  context.textBaseline = 'top'
  for (const line of lines) {
    context.font = line.font
    context.fillStyle = line.color
    context.fillText(line.text, margin, line.y)
  }
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error('Couldn’t create the recap image.'))),
      'image/png',
    )
  })
}
