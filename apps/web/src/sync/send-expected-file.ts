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
  | { kind: 'failed'; problem: string; mayHaveArrived?: true }
  /** The next file would fail for the same reason. */
  | { kind: 'held'; problem: string; mayHaveArrived?: true }
  /** A file arrived for this expense before, which can be another one. */
  | { kind: 'already_received' }
  /** The expense doesn’t wait for a file any more. */
  | { kind: 'not_expected' }
  /** The AI connection can’t read this account, so no file can be added this way. */
  | { kind: 'history_too_long' }
  /** The answer isn’t for this screen any more. */
  | { kind: 'stopped' }

const failed = (problem: string): SendOutcome => ({ kind: 'failed', problem })
const unclear = (problem: string): SendOutcome => ({
  kind: 'failed',
  problem,
  mayHaveArrived: true,
})
const held = (problem: string): SendOutcome => ({ kind: 'held', problem })

function outcomeOf(result: ApiResult<ReceivedReceipt>): SendOutcome {
  if (result.success) {
    return { kind: 'added', place: result.data.status === 'in_tray' ? 'tray' : 'expense' }
  }
  const { code, status, error } = result
  if (status === undefined) {
    const problem = `The connection was lost. ${whatToDo(result)}`
    return { kind: 'held', problem, mayHaveArrived: true }
  }
  if (status === 401) return held(whatToDo(result))
  switch (code) {
    case 'already_received':
    case 'not_expected':
    case 'history_too_long':
      return { kind: code }
    case 'receipts_off':
      return held('This server doesn’t keep receipts.')
    case 'storage_full':
      return held(`${error}. Try again when there is space.`)
    case 'too_large':
      return failed('This file is too large. Files can be up to 5 MB.')
    case 'wrong_type':
      return failed('Use a JPEG, PNG, WebP or PDF file.')
    case 'busy':
      return unclear('Your devices were syncing at the same time. Try again.')
    default: {
      const problem = 'The server couldn’t add this file. Try again.'
      return status >= 500 ? unclear(problem) : failed(problem)
    }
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
