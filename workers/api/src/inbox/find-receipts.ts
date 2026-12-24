import { derivedId } from '@pancakemaker/ledger/derived-id'
import { MAX_RECEIPT_BYTES, type ReceiptContentType } from '@pancakemaker/shared'
import type { Email } from 'postal-mime'
import { emailFiles, fileHash, type EmailFile, type LayoutPicture } from './email-content.js'
import { emailPage, hasNumber } from './email-page.js'
import { isPhoto, preparePicture } from './prepare-picture.js'
import { printPage } from './print-page.js'
import type { InboxBindings } from './setup.js'

export type Problem = 'too_many' | 'too_large' | 'unreadable' | 'storage_full'

export interface NotSaved {
  name: string
  problem: Problem
}

export interface InboxEmail {
  id: string
  userId: string
  email: Email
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

async function prepareFile(
  env: InboxBindings,
  userId: string,
  { kind, bytes }: EmailFile,
  now: Date,
): Promise<Prepared> {
  if (kind === 'unreadable') return 'unreadable'
  if (kind === 'pdf') return asPdf(new Uint8Array(bytes).buffer)
  const picture = await preparePicture(env, userId, bytes, now)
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

async function photosIn(env: InboxBindings, layout: LayoutPicture[]): Promise<LayoutPicture[]> {
  const photos: LayoutPicture[] = []
  for (const picture of layout) {
    if (picture.type !== 'image/gif' && (await isPhoto(env.IMAGES, picture.bytes))) {
      photos.push(picture)
    }
  }
  return photos
}

/**
 * Prepares every receipt and stores nothing. The IDs come from the email and the file, so another
 * try gives the same ones.
 */
export async function findReceipts(
  env: InboxBindings,
  { id, userId, email }: InboxEmail,
  now: Date,
): Promise<Found> {
  const { files, layout } = emailFiles(email)
  const found: Found = { receipts: [], notSaved: [] }
  const seen = new Set<string>()
  const addFile = async (file: EmailFile): Promise<void> => {
    const fileId = await derivedId(`${id}:${await fileHash(file.bytes)}`)
    if (seen.has(fileId)) return
    seen.add(fileId)
    const isFull = found.receipts.length === MAX_RECEIPTS
    const prepared = isFull ? 'too_many' : await prepareFile(env, userId, file, now)
    add(found, fileId, file.name, prepared)
  }

  for (const file of files) await addFile(file)
  const hasFile = found.receipts.length > 0 || found.notSaved.length > 0
  const photos = await photosIn(env, layout)
  for (const { name, bytes } of photos) await addFile({ name, kind: 'picture', bytes })
  // A large picture can be a photo of the receipt, or only decorate an email that is one.
  const isOnlyPhotos = photos.length > 0 && !hasNumber(email.html ?? '')
  if (hasFile || isOnlyPhotos) return found

  const page = pageOf(
    email,
    layout.filter((picture) => !photos.includes(picture)),
  )
  if (page) {
    const pdf = asPdf(await printPage(env, userId, page, now))
    add(found, await derivedId(`${id}:email`), THE_EMAIL, pdf)
  }
  return found
}
