import { derivedId } from '@pancakemaker/ledger/derived-id'
import type { Attachment, Email } from 'postal-mime'
import { detectContentType } from '../lib/receipt-files.js'

export interface EmailFile {
  name: string
  kind: 'pdf' | 'picture' | 'unreadable'
  bytes: Uint8Array
}

export interface LayoutPicture {
  name: string
  /** Without the angle brackets. */
  contentId: string
  type: string
  bytes: Uint8Array
}

const NO_NAME = 'A file without a name'
const MAX_SUBJECT_CHARACTERS = 200
const HEIC = 'image/heic'
const HEIC_BRANDS = new Set(['heic', 'heix', 'heim', 'heis', 'hevc', 'hevx', 'mif1', 'msf1'])
const RECEIPT_TYPE = /^(?:application\/(?:x-)?pdf|image\/(?:jpe?g|png|webp|hei[cf]))$/i
const RECEIPT_NAME = /\.(?:pdf|jpe?g|png|webp|hei[cf])$/i
const CONTENT_ID = /cid:([^"'\s)>]+)/gi
const FORWARDED = /^(?:(?:fwd?|re)\s*:\s*)+/i

const text = (bytes: Uint8Array, from: number, to: number): string =>
  String.fromCharCode(...bytes.subarray(from, to))

function typeOf(bytes: Uint8Array): string | null {
  if (text(bytes, 0, 4) === 'GIF8') return 'image/gif'
  if (text(bytes, 4, 8) === 'ftyp' && HEIC_BRANDS.has(text(bytes, 8, 12))) return HEIC
  return detectContentType(bytes)
}

const bytesOf = ({ content }: Attachment): Uint8Array =>
  typeof content === 'string' ? new TextEncoder().encode(content) : new Uint8Array(content)

function decoded(id: string): string {
  try {
    return decodeURIComponent(id)
  } catch {
    return id
  }
}

export function mentionedContentIds(html: string): Set<string> {
  return new Set(Array.from(html.matchAll(CONTENT_ID), ([, id]) => decoded(id)))
}

export function replaceContentIds(
  html: string,
  sourceOf: (id: string) => string | undefined,
): string {
  return html.replace(CONTENT_ID, (mention, id: string) => sourceOf(decoded(id)) ?? mention)
}

function kindOf(type: string | null, attachment: Attachment): EmailFile['kind'] | null {
  if (type === 'application/pdf') return 'pdf'
  if (type && type !== 'image/gif') return 'picture'
  const claimsToBeOne =
    RECEIPT_TYPE.test(attachment.mimeType) || RECEIPT_NAME.test(attachment.filename ?? '')
  return claimsToBeOne ? 'unreadable' : null
}

export function emailFiles(email: Email): { files: EmailFile[]; layout: LayoutPicture[] } {
  const files: EmailFile[] = []
  const layout: LayoutPicture[] = []
  const shown = mentionedContentIds(email.html ?? '')
  for (const attachment of email.attachments) {
    const bytes = bytesOf(attachment)
    const type = typeOf(bytes)
    const name = attachment.filename || NO_NAME
    const contentId = attachment.contentId?.replace(/^<|>$/g, '')
    // The browser that makes the PDF can't show HEIC, so such a photo is a file.
    if (contentId && shown.has(contentId) && type?.startsWith('image/') && type !== HEIC) {
      layout.push({ name, contentId, type, bytes })
      continue
    }
    const kind = kindOf(type, attachment)
    if (kind) files.push({ name, kind, bytes })
  }
  return { files, layout }
}

export function subjectText(subject: string | undefined): string | null {
  const line = (subject ?? '').replace(/[\s\p{Cc}]+/gu, ' ').trim()
  const characters = [...line.replace(FORWARDED, '')].slice(0, MAX_SUBJECT_CHARACTERS)
  return characters.join('').trim() || null
}

export async function fileHash(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

/** The same for each delivery of an email, so nothing in it may change on the way. */
export async function emailId(userId: string, email: Email): Promise<string> {
  const files = await Promise.all(email.attachments.map((file) => fileHash(bytesOf(file))))
  const { messageId, date, subject, html, text: plainText } = email
  return derivedId(JSON.stringify([userId, messageId, date, subject, html, plainText, files]))
}
