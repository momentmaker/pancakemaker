import { Buffer } from 'node:buffer'
import { replaceContentIds, type LayoutPicture } from './email-content.js'

export interface EmailText {
  from: string
  date: string
  subject: string
  html: string
  text: string
  layout: LayoutPicture[]
}

const MAX_LAYOUT_BYTES = 8 * 1024 * 1024
const POLICY =
  "default-src 'none'; img-src data:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"
const STYLE = `
  #sent-as { font: 13px/1.5 system-ui, sans-serif; color: #000; border-bottom: 1px solid #999; margin: 0 0 16px; padding: 0 0 12px; }
  #sent-as p { margin: 0; overflow-wrap: anywhere; }
  #plain { font: 13px/1.5 system-ui, sans-serif; white-space: pre-wrap; overflow-wrap: anywhere; }
  img { max-width: 100%; }
  iframe, object, embed, video, audio { display: none; }`

const escapeHtml = (text: string): string =>
  text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`)

function hasText(html: string): boolean {
  const text = html
    .replace(/<(style|script|title)\b[\s\S]*?<\/\1\s*>|<!--[\s\S]*?-->|<[^>]*>/gi, ' ')
    .replace(/&(?:nbsp|zwnj|zwj|shy|#\d+|#x[\da-f]+);/gi, ' ')
  return /[\p{L}\p{N}]/u.test(text)
}

function withPictures(html: string, layout: LayoutPicture[]): string {
  const sources = new Map<string, string>()
  let left = MAX_LAYOUT_BYTES
  for (const { contentId, type, bytes } of layout) {
    if (bytes.byteLength > left) continue
    left -= bytes.byteLength
    sources.set(contentId, `data:${type};base64,${Buffer.from(bytes).toString('base64')}`)
  }
  return replaceContentIds(html, (id) => sources.get(id))
}

/** A page that shows the email and loads nothing, or null if there is nothing to show. */
export function emailPage(email: EmailText): string | null {
  const { from, date, subject, html, text, layout } = email
  const showsHtml = hasText(html) || layout.length > 0
  if (!showsHtml && !hasText(text)) return null
  // The policy doesn’t stop a refresh, which would leave the page.
  const content = showsHtml
    ? withPictures(html.replace(/<\/?(?:meta|base|link)\b[^>]*>/gi, ' '), layout)
    : `<div id="plain">${escapeHtml(text)}</div>`
  const lines = [
    ['From', from],
    ['Date', date],
    ['Subject', subject],
  ]
  const sentAs = lines
    .filter(([, value]) => value)
    .map(([name, value]) => `<p><b>${name}:</b> ${escapeHtml(value)}</p>`)
    .join('')
  return `<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${POLICY}"><style>${STYLE}</style></head><body><div id="sent-as">${sentAs}</div>${content}</body></html>`
}
