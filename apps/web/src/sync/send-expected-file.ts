import {
  prepareReceiptFile,
  ReceiptFileError,
  type DecodeImage,
  type PreparedReceipt,
} from '../lib/receipt-image.js'
import { uploadExpectedFile, whatToDo, type AskAi, type ReceivedReceipt } from './ai-api.js'
import type { ApiResult } from './api-client.js'

export type SendOutcome =
  | { kind: 'added'; place: 'expense' | 'tray' }
  | { kind: 'failed'; problem: string }
  /** The next file would fail for the same reason. */
  | { kind: 'held'; problem: string }
  /** The expense doesn’t wait for a file any more. */
  | { kind: 'not_expected' }
  /** The answer isn’t for this screen any more. */
  | { kind: 'stopped' }

const failed = (problem: string): SendOutcome => ({ kind: 'failed', problem })
const held = (problem: string): SendOutcome => ({ kind: 'held', problem })

function outcomeOf(result: ApiResult<ReceivedReceipt>): SendOutcome {
  if (result.success) {
    return { kind: 'added', place: result.data.status === 'in_tray' ? 'tray' : 'expense' }
  }
  const { code, status, error } = result
  if (status === undefined) return held(`The connection was lost. ${whatToDo(result)}`)
  if (status === 401) return held(whatToDo(result))
  switch (code) {
    case 'already_received':
      return { kind: 'added', place: 'expense' }
    case 'not_expected':
      return { kind: 'not_expected' }
    case 'storage_full':
      return held(`${error}. Try again when there is space.`)
    case 'too_large':
      return failed('This file is too large. Files can be up to 5 MB.')
    case 'wrong_type':
      return failed('Use a JPEG, PNG, WebP or PDF file.')
    default:
      return failed(
        status === 503
          ? 'Your devices were syncing at the same time. Try again.'
          : 'The server couldn’t add this file. Try again.',
      )
  }
}

/** Sends a file to the expense that waits for it, a photo in a smaller size. */
export async function sendExpectedFile(
  ask: AskAi,
  id: string,
  file: File,
  decode?: DecodeImage,
): Promise<SendOutcome> {
  let prepared: PreparedReceipt
  try {
    prepared = await prepareReceiptFile(file, decode)
  } catch (error) {
    if (error instanceof ReceiptFileError) return failed(`${error.message}.`)
    console.error('Couldn’t prepare the receipt', error)
    return failed('Couldn’t read this file. Try again.')
  }
  const result = await ask(() => uploadExpectedFile(id, prepared.contentType, prepared.bytes))
  return result ? outcomeOf(result) : { kind: 'stopped' }
}
