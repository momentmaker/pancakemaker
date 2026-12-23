import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DecodeImage } from '../lib/receipt-image.js'
import type { AskAi } from './ai-api.js'
import { storeToken } from './api-client.js'
import { sendExpectedFile, type SendOutcome } from './send-expected-file.js'

const pdf = new File(['%PDF-1.7'], 'tea.pdf', { type: 'application/pdf' })
const ask: AskAi = (call) => call()

const camera: DecodeImage = async () => ({
  width: 3000,
  height: 4000,
  encode: async (width, height) => new Uint8Array((width * height) / 100).buffer,
  close: () => {},
})

function answerWith(body: unknown, status = 200): ReturnType<typeof vi.spyOn> {
  storeToken('test-token')
  return vi
    .spyOn(globalThis, 'fetch')
    .mockImplementation(async () => new Response(JSON.stringify(body), { status }))
}

const refusal = (
  code: string | undefined,
  status: number,
  error = 'Refused',
): Promise<SendOutcome> => {
  answerWith({ error, code }, status)
  return sendExpectedFile(ask, 'expected-1', pdf)
}

afterEach(() => {
  vi.restoreAllMocks()
  localStorage.clear()
})

describe('sendExpectedFile', () => {
  it('sends the file with its type to the expected receipt', async () => {
    // #given
    const fetch = answerWith({ status: 'attached' })

    // #when
    await sendExpectedFile(ask, 'expected-1', pdf)

    // #then
    const [url, options] = fetch.mock.calls[0] as [string, RequestInit]
    expect(new URL(url).pathname).toBe('/ai/expected/expected-1/file')
    expect(options.method).toBe('PUT')
    expect(options.headers).toMatchObject({ 'Content-Type': 'application/pdf' })
  })

  it('sends a photo smaller than it was chosen', async () => {
    // #given
    const fetch = answerWith({ status: 'attached' })
    const photo = new File([new Uint8Array(4_000_000)], 'tea.png', { type: 'image/png' })

    // #when
    await sendExpectedFile(ask, 'expected-1', photo, camera)

    // #then
    const options = fetch.mock.calls[0][1] as RequestInit
    expect((options.body as ArrayBuffer).byteLength).toBe(30_000)
    expect(options.headers).toMatchObject({ 'Content-Type': 'image/jpeg' })
  })

  it.each([
    ['its expense', 'attached', 'expense'],
    ['Receipts to review', 'in_tray', 'tray'],
  ] as const)('says that the file is in %s', async (_, status, place) => {
    answerWith({ status })
    expect(await sendExpectedFile(ask, 'expected-1', pdf)).toEqual({ kind: 'added', place })
  })

  it('says when a file arrived before', async () => {
    expect(await refusal('already_received', 409)).toEqual({ kind: 'already_received' })
  })

  it('says when the expense waits no more', async () => {
    expect(await refusal('not_expected', 404)).toEqual({ kind: 'not_expected' })
  })

  it('says when the account has too much history', async () => {
    expect(await refusal('history_too_long', 409)).toEqual({ kind: 'history_too_long' })
  })

  it.each([
    ['too_large', 413, 'This file is too large'],
    ['wrong_type', 415, 'Use a JPEG, PNG, WebP or PDF file'],
    [undefined, 400, 'The server couldn’t add this file. Try again.'],
  ])('fails only this file on %s %i', async (code, status, text) => {
    expect(await refusal(code, status)).toEqual({
      kind: 'failed',
      problem: expect.stringContaining(text),
    })
  })

  it.each([
    ['busy', 503, 'Your devices were syncing at the same time. Try again.'],
    [undefined, 503, 'The server couldn’t add this file. Try again.'],
    [undefined, 500, 'The server couldn’t add this file. Try again.'],
  ])('can’t tell whether the file arrived on %s %i', async (code, status, problem) => {
    expect(await refusal(code, status)).toEqual({ kind: 'failed', problem, mayHaveArrived: true })
  })

  it.each([
    ['receipts_off', 404, 'This server doesn’t keep receipts.'],
    [undefined, 401, 'sign-in wasn’t accepted'],
    ['storage_full', 413, 'Receipt storage is full. 10 MB of 10 MB is used. Try again'],
  ])('holds the other files too on %s %i', async (code, status, text) => {
    const error = 'Receipt storage is full. 10 MB of 10 MB is used'
    expect(await refusal(code, status, error)).toEqual({
      kind: 'held',
      problem: expect.stringContaining(text),
    })
  })

  it('holds the other files too when the connection is lost', async () => {
    // #given
    storeToken('test-token')
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('Failed to fetch'))

    // #then
    expect(await sendExpectedFile(ask, 'expected-1', pdf)).toEqual({
      kind: 'held',
      problem: expect.stringContaining('Check your internet connection'),
      mayHaveArrived: true,
    })
  })

  it('stops when the answer is for another account', async () => {
    expect(await sendExpectedFile(async () => null, 'expected-1', pdf)).toEqual({ kind: 'stopped' })
  })

  it('says what to do with a file that can’t be prepared, and sends nothing', async () => {
    // #given
    const fetch = answerWith({ status: 'attached' })
    const heic = new File(['x'], 'tea.heic')
    const unsupported: DecodeImage = () => Promise.reject(new Error('unsupported'))

    // #when
    const outcome = await sendExpectedFile(ask, 'expected-1', heic, unsupported)

    // #then
    expect(outcome).toEqual({ kind: 'failed', problem: 'Save this photo as a JPEG and try again.' })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('fails only this file when the browser runs out of memory', async () => {
    // #given
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const broken: DecodeImage = async () => ({
      width: 10,
      height: 10,
      encode: () => Promise.reject(new Error('out of memory')),
      close: () => {},
    })

    // #then
    expect(await sendExpectedFile(ask, 'expected-1', new File(['x'], 'tea.jpg'), broken)).toEqual({
      kind: 'failed',
      problem: 'Couldn’t read this file. Try again.',
    })
  })
})
