import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { sign } from 'hono/jwt'
import app from '../index.js'
import { createToken } from '../lib/jwt.js'
import {
  makeReceiptLink,
  makeUploadLink,
  readReceiptLink,
  readUploadLink,
} from './receipt-links.js'

const JWT_SECRET = 'test-secret-key-for-testing'
const ENV = { JWT_SECRET, API_URL: 'https://api.example.com' }
const LINK_KEY = `${JWT_SECRET}:receipt-link`
const UPLOAD_KEY = `${JWT_SECRET}:receipt-upload`
const UPLOAD = { userId: 'user-1', connectionId: 'connection-1', expectedId: 'expected-1' }
const FILE = { userId: 'user-1', receiptId: 'receipt-1' }
const NOW = new Date('2026-12-22T10:00:00.000Z')
const IN_AN_HOUR = NOW.getTime() / 1000 + 3600

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
})

afterEach(() => {
  vi.useRealTimers()
})

const PREFIX = 'https://api.example.com/ai/files/'

async function makeToken(): Promise<string> {
  return (await makeReceiptLink(ENV, FILE)).slice(PREFIX.length)
}

const UPLOAD_PREFIX = 'https://api.example.com/ai/uploads/'

async function makeUploadToken(): Promise<string> {
  return (await makeUploadLink(ENV, UPLOAD)).slice(UPLOAD_PREFIX.length)
}

const afterMinutes = (minutes: number, seconds = 0): Date =>
  new Date(NOW.getTime() + (minutes * 60 + seconds) * 1000)

describe('a receipt link', () => {
  it('leads to the file on this server', async () => {
    // #when
    const link = await makeReceiptLink(ENV, FILE)

    // #then
    expect(link.startsWith(PREFIX)).toBe(true)
    expect(await readReceiptLink(JWT_SECRET, link.slice(PREFIX.length))).toEqual(FILE)
  })

  it('works until just before 15 minutes are over', async () => {
    // #given
    const token = await makeToken()

    // #when
    vi.setSystemTime(afterMinutes(14, 59))

    // #then
    expect(await readReceiptLink(JWT_SECRET, token)).toEqual(FILE)
  })

  it('stops after 15 minutes', async () => {
    // #given
    const token = await makeToken()

    // #when
    vi.setSystemTime(afterMinutes(15))

    // #then
    expect(await readReceiptLink(JWT_SECRET, token)).toBeNull()
  })

  it('stops working when its contents are changed', async () => {
    // #given
    const [header, , signature] = (await makeToken()).split('.')
    const changed = btoa(
      JSON.stringify({
        purpose: 'receipt-link',
        sub: 'user-2',
        receipt: 'receipt-1',
        exp: IN_AN_HOUR,
      }),
    ).replace(/=+$/, '')

    // #then
    expect(await readReceiptLink(JWT_SECRET, `${header}.${changed}.${signature}`)).toBeNull()
  })

  it.each(['', 'not-a-token', 'a.b.c'])('refuses %j', async (token) => {
    expect(await readReceiptLink(JWT_SECRET, token)).toBeNull()
  })

  it('refuses a sign-in token', async () => {
    // #given
    const token = await createToken('user-1', JWT_SECRET)

    // #then
    expect(await readReceiptLink(JWT_SECRET, token)).toBeNull()
  })

  it('cannot be used as a sign-in token', async () => {
    // #given
    const token = await makeToken()

    // #when
    const res = await app.request(
      '/receipts/config',
      { headers: { Authorization: `Bearer ${token}` } },
      { JWT_SECRET },
    )

    // #then
    expect(res.status).toBe(401)
  })

  it('refuses a token made with the same key for something else', async () => {
    // #given
    const claims = { sub: 'user-1', receipt: 'receipt-1', exp: IN_AN_HOUR }
    const other = await sign({ ...claims, purpose: 'something-else' }, LINK_KEY)
    const none = await sign(claims, LINK_KEY)

    // #then
    expect(await readReceiptLink(JWT_SECRET, other)).toBeNull()
    expect(await readReceiptLink(JWT_SECRET, none)).toBeNull()
  })

  it('refuses another signing algorithm', async () => {
    // #given
    const claims = {
      purpose: 'receipt-link',
      sub: 'user-1',
      receipt: 'receipt-1',
      exp: IN_AN_HOUR,
    }

    // #then
    expect(await readReceiptLink(JWT_SECRET, await sign(claims, LINK_KEY, 'HS256'))).toEqual(FILE)
    expect(await readReceiptLink(JWT_SECRET, await sign(claims, LINK_KEY, 'HS512'))).toBeNull()
  })
})

describe('an upload link', () => {
  it('leads to the upload address on this server', async () => {
    // #when
    const link = await makeUploadLink(ENV, UPLOAD)

    // #then
    expect(link.startsWith(UPLOAD_PREFIX)).toBe(true)
    expect(await readUploadLink(JWT_SECRET, link.slice(UPLOAD_PREFIX.length))).toEqual(UPLOAD)
  })

  it('works until just before 15 minutes are over', async () => {
    // #given
    const token = await makeUploadToken()

    // #when
    vi.setSystemTime(afterMinutes(14, 59))

    // #then
    expect(await readUploadLink(JWT_SECRET, token)).toEqual(UPLOAD)
  })

  it('stops after 15 minutes', async () => {
    // #given
    const token = await makeUploadToken()

    // #when
    vi.setSystemTime(afterMinutes(15))

    // #then
    expect(await readUploadLink(JWT_SECRET, token)).toBeNull()
  })

  it.each(['', 'not-a-token', 'a.b.c'])('refuses %j', async (token) => {
    expect(await readUploadLink(JWT_SECRET, token)).toBeNull()
  })

  it('refuses a download link', async () => {
    expect(await readUploadLink(JWT_SECRET, await makeToken())).toBeNull()
  })

  it('cannot be used as a download link', async () => {
    expect(await readReceiptLink(JWT_SECRET, await makeUploadToken())).toBeNull()
  })

  it('refuses a sign-in token', async () => {
    expect(await readUploadLink(JWT_SECRET, await createToken('user-1', JWT_SECRET))).toBeNull()
  })

  it('cannot be used as a sign-in token', async () => {
    // #given
    const token = await makeUploadToken()

    // #when
    const res = await app.request(
      '/receipts/config',
      { headers: { Authorization: `Bearer ${token}` } },
      { JWT_SECRET },
    )

    // #then
    expect(res.status).toBe(401)
  })

  it('has to be signed with its own key, for its own purpose, and be complete', async () => {
    // #given
    const claims = {
      purpose: 'receipt-upload',
      sub: 'user-1',
      connection: 'connection-1',
      expected: 'expected-1',
      exp: IN_AN_HOUR,
    }
    const read = async (changes: object, key = UPLOAD_KEY) =>
      readUploadLink(JWT_SECRET, await sign({ ...claims, ...changes }, key))

    // #then
    expect(await read({})).toEqual(UPLOAD)
    expect(await read({}, LINK_KEY)).toBeNull()
    expect(await read({}, JWT_SECRET)).toBeNull()
    expect(await read({ purpose: 'receipt-link' })).toBeNull()
    expect(await read({ sub: 1 })).toBeNull()
    expect(await read({ connection: null })).toBeNull()
    expect(await read({ expected: null })).toBeNull()
  })
})
