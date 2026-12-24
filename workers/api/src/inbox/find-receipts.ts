import { derivedId } from '@pancakemaker/ledger/derived-id'
import { MAX_RECEIPT_BYTES, type ReceiptContentType } from '@pancakemaker/shared'
import type { Email } from 'postal-mime'
import { emailFiles, fileHash, type EmailFile, type LayoutPicture } from './email-content.js'
import { emailPage } from './email-page.js'
import { preparePicture } from './prepare-picture.js'
import { printPage } from './print-page.js'
import type { InboxBindings } from './setup.js'

export type Problem = 'too_many' | 'too_large' | 'unreadable' | 'storage_full'

export interface NotSaved {
  name: string
  problem: Problem
}

export interface FoundReceipt {
  id: string
  name: string
  bytes: ArrayBuffer
  contentType: ReceiptContentType
}

export interface Found {
  receipts: FoundReceipt[]
  notSaved: NotSaved[]
}

type Prepared = Pick<FoundReceipt, 'bytes' | 'contentType'> | Problem | 'small'

const MAX_RECEIPTS = 20
const THE_EMAIL = 'The email itself'

function asPdf(bytes: ArrayBuffer): Prepared {
  return bytes.byteLength > MAX_RECEIPT_BYTES
    ? 'too_large'
    : { bytes, contentType: 'application/pdf' }
}

async function prepareFile(env: InboxBindings, { kind, bytes }: EmailFile): Promise<Prepared> {
  if (kind === 'unreadable') return 'unreadable'
  if (kind === 'pdf') return asPdf(new Uint8Array(bytes).buffer)
  const picture = await preparePicture(env.IMAGES, bytes)
  return typeof picture === 'string' ? picture : { bytes: picture, contentType: 'image/jpeg' }
}

function add(found: Found, id: string, name: string, prepared: Prepared): void {
  if (prepared === 'small') return
  if (typeof prepared === 'string') found.notSaved.push({ name, problem: prepared })
  else found.receipts.push({ id, name, ...prepared })
}

function pageOf(email: Email, layout: LayoutPicture[]): string | null {
  const { from, headers, subject, html, text } = email
  return emailPage({
    from: [from?.name, from?.address && `<${from.address}>`].filter(Boolean).join(' '),
    date: headers.find((header) => header.key === 'date')?.value ?? '',
    subject: subject ?? '',
    html: html ?? '',
    text: text ?? '',
    layout,
  })
}

/**
 * Prepares every receipt and stores nothing. The IDs come from the email and the file, so another
 * try gives the same ones.
 */
export async function findReceipts(
  env: InboxBindings,
  email: Email,
  id: string,
  now: Date,
): Promise<Found> {
  const { files, layout } = emailFiles(email)
  const found: Found = { receipts: [], notSaved: [] }
  const seen = new Set<string>()
  for (const file of files) {
    const fileId = await derivedId(`${id}:${await fileHash(file.bytes)}`)
    if (seen.has(fileId)) continue
    seen.add(fileId)
    const isFull = found.receipts.length === MAX_RECEIPTS
    add(found, fileId, file.name, isFull ? 'too_many' : await prepareFile(env, file))
  }
  if (found.receipts.length > 0 || found.notSaved.length > 0) return found

  const page = pageOf(email, layout)
  if (page) {
    add(found, await derivedId(`${id}:email`), THE_EMAIL, asPdf(await printPage(env, page, now)))
  }
  return found
}
