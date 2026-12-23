import type { OAuthHelpers } from '@cloudflare/workers-oauth-provider'
import { Hono, type Context } from 'hono'
import { routePath } from 'hono/route'
import { readBatchActivity } from '../ai/activity.js'
import { listBatches } from '../ai/batches.js'
import { disconnect, listConnections } from '../ai/connections.js'
import {
  InvalidFilterError,
  isForTheAi,
  isHistoryTooLong,
  UnknownBatchError,
} from '../ai/errors.js'
import { copyOf, findPerson } from '../ai/people.js'
import { readReceiptLink, readUploadLink } from '../ai/receipt-links.js'
import type { ReceivedReceipt, ReceiveRefusal } from '../ai/receive-receipt.js'
import { aiIsSetUp, type AiBindings } from '../ai/setup.js'
import { fullChangeView } from '../ai/snapshots.js'
import {
  findKeptFile,
  receiptFileResponse,
  receiptKey,
  receiptStorage,
} from '../lib/receipt-files.js'
import { readReceiptBody, type FileRefusal } from '../lib/receipt-store.js'
import { requireAuth } from '../middleware/auth.js'
import type { AppEnv } from '../types.js'

type AiEnv = AppEnv & { Bindings: AiBindings }

// One app can have several connections, so its ID isn't enough to find the right grant.
async function revokeGrantOf(
  oauth: OAuthHelpers,
  userId: string,
  connectionId: string,
): Promise<void> {
  let cursor: string | undefined
  do {
    const page = await oauth.listUserGrants(userId, { cursor })
    const grant = page.items.find(({ metadata }) => metadata?.connectionId === connectionId)
    if (grant) return oauth.revokeGrant(grant.id, userId)
    cursor = page.cursor
  } while (cursor)
}

export const aiRoutes = new Hono<AiEnv>()

aiRoutes.use('/*', async (c, next) => {
  if (!aiIsSetUp(c.env)) {
    return c.json({ error: 'The AI connection is not set up on this server', code: 'ai_off' }, 404)
  }
  await next()
})

// With the pattern of the route, because the address of a file link holds its token.
function logFailure(c: Context<AiEnv>, error: unknown): void {
  const name = error instanceof Error ? error.name : 'unknown'
  console.error('An AI route failed', { route: routePath(c, -1), error: name })
}

aiRoutes.onError((error, c) => {
  if (error instanceof InvalidFilterError) return c.json({ error: error.message }, 400)
  logFailure(c, error)
  return c.json({ error: 'Something went wrong' }, 500)
})

aiRoutes.get('/files/:token', async (c) => {
  const linked = await readReceiptLink(c.env.JWT_SECRET, c.req.param('token'))
  if (!linked || !c.env.RECEIPTS) return c.notFound()
  const { userId, receiptId } = linked
  const file = await findKeptFile(c.env.DB, userId, receiptId)
  const object = file && (await c.env.RECEIPTS.get(receiptKey(userId, receiptId)))
  if (!object) return c.notFound()
  return receiptFileResponse(file, object.body, {
    'Cache-Control': 'private, no-store',
    'Referrer-Policy': 'no-referrer',
  })
})

aiRoutes.get('/connections', requireAuth, async (c) =>
  c.json({
    address: `${c.env.API_URL}/mcp`,
    connections: await listConnections(c.env.DB, c.get('userId'), new Date()),
  }),
)

aiRoutes.delete('/connections/:id', requireAuth, async (c) => {
  const id = c.req.param('id')
  const userId = c.get('userId')
  if (!(await disconnect(c.env.DB, userId, id, new Date()))) {
    return c.json({ error: 'Connection not found' }, 404)
  }
  try {
    if (c.env.OAUTH_PROVIDER) await revokeGrantOf(c.env.OAUTH_PROVIDER, userId, id)
  } catch (error) {
    const name = error instanceof Error ? error.name : 'unknown'
    console.error('Revoking a disconnected AI’s access failed', { error: name })
  }
  return c.json({ ok: true })
})

const batchNotFound = (c: Context<AiEnv>): Response =>
  c.json({ error: new UnknownBatchError().message }, 404)

aiRoutes.get('/activity', requireAuth, async (c) => {
  const page = { cursor: c.req.query('cursor'), now: new Date() }
  return c.json(await listBatches(c.env.DB, c.get('userId'), page))
})

aiRoutes.get('/activity/:id', requireAuth, async (c) => {
  const page = { cursor: c.req.query('cursor'), now: new Date() }
  const found = await readBatchActivity(
    c.env.DB,
    c.get('userId'),
    c.req.param('id'),
    page,
    fullChangeView,
  )
  return found ? c.json(found) : batchNotFound(c)
})

aiRoutes.post('/activity/:id/undo', requireAuth, async (c) => {
  const person = await findPerson(c.env.DB, c.get('userId'))
  if (!person) return batchNotFound(c)
  try {
    return c.json(await copyOf(c.env, person).undo(person, c.req.param('id')))
  } catch (error) {
    if (!isForTheAi(error)) throw error
    // By name, because an error from the Durable Object isn't an instance of its class here.
    if (error.name === 'UnknownBatchError') return batchNotFound(c)
    if (isHistoryTooLong(error)) return historyTooLong(c, 'undo')
    return c.json({ error: error.message, code: 'cannot_undo' }, 409)
  }
})

const RECEIPTS_OFF = { error: 'Receipts are not set up on this server', code: 'receipts_off' }
const BAD_LINK = {
  error:
    'This link has expired or isn’t complete. Call expect_receipts again for a new one, then send the file there.',
  code: 'bad_link',
}
const NOT_EXPECTED = {
  ai:
    'This file isn’t expected any more, so it wasn’t saved: its batch was undone, another file was ' +
    'asked for in its place, or it was asked for over 30 days ago. If you called ' +
    'expect_receipts again since, use the link from that answer. Otherwise, if the person still ' +
    'wants it, call expect_receipts again, with extra: true if the expense has or waits for ' +
    'another file.',
  person:
    'This receipt isn’t expected any more: what the AI did was undone, it asked for another file ' +
    'instead, or it asked over 30 days ago. ' +
    'You can still add the file to its expense yourself.',
}
// Connecting again makes a new connection, so the link of the old one never works again.
const CANNOT_EDIT = {
  error:
    'This connection can’t edit any more, so the file wasn’t saved. The person can add it on the ' +
    'page from expect_receipts, or connect the app again; then call expect_receipts for a new link.',
  code: 'cannot_edit',
}
const ALREADY_RECEIVED = {
  ai:
    'A file already arrived for this receipt, so this one wasn’t saved. If it’s the same file, ' +
    'there’s nothing left to do. If it’s another file for the same expense, call expect_receipts ' +
    'with extra: true, and with another file_name if the names are the same.',
  person:
    'A file already arrived for this receipt, so this one wasn’t saved. If it’s the same file, ' +
    'there’s nothing left to do.',
}

const TOO_LONG_TO_SAVE =
  'This account has more history than an AI connection can read, so the file wasn’t saved, and ' +
  'sending it again won’t help.'
const HISTORY_TOO_LONG = {
  ai: `${TOO_LONG_TO_SAVE} The person can add the receipt to its expense in Pancakemaker instead.`,
  person: `${TOO_LONG_TO_SAVE} You can add the receipt to its expense in Pancakemaker instead.`,
  waiting:
    'This account has more history than an AI connection can read, so what is waiting can’t be ' +
    'shown. You can add each receipt to its expense in Pancakemaker instead.',
  undo:
    'This account has more history than an AI connection can read, so nothing was undone. You can ' +
    'still change the expenses yourself in Pancakemaker.',
}

const historyTooLong = (c: Context<AiEnv>, answer: keyof typeof HISTORY_TOO_LONG): Response =>
  c.json({ error: HISTORY_TOO_LONG[answer], code: 'history_too_long' }, 409)

// Only for an AI, because the app has its own words for what to do about a refused file.
const NEXT_FOR_AI: Partial<Record<string, string>> = {
  too_large: 'Send a smaller file to the same link.',
  wrong_type: 'Send one of those to the same link.',
  storage_full: 'Tell the person. The file can be sent again once there is space.',
}

type Sender = 'ai' | 'person'

function fileRefused(c: Context<AiEnv>, sender: Sender, { status, body }: FileRefusal): Response {
  const next = sender === 'ai' && NEXT_FOR_AI[body.code]
  return c.json(next ? { ...body, error: `${body.error}. ${next}` } : body, status)
}

function refused(c: Context<AiEnv>, sender: Sender, refusal: ReceiveRefusal): Response {
  if ('file' in refusal) return fileRefused(c, sender, refusal.file)
  const { code } = refusal
  return code === 'not_expected'
    ? c.json({ error: NOT_EXPECTED[sender], code }, 404)
    : c.json({ error: ALREADY_RECEIVED[sender], code }, 409)
}

interface Upload {
  userId: string
  connectionId: string | null // null for the person
  expectedId: string
  declaredType: string | null | undefined
}

async function receiveFile(c: Context<AiEnv>, upload: Upload): Promise<ReceivedReceipt | Response> {
  const { userId, connectionId, expectedId, declaredType } = upload
  const sender = connectionId === null ? 'person' : 'ai'
  const person = await findPerson(c.env.DB, userId)
  if (!person) return refused(c, sender, { status: 'refused', code: 'not_expected' })
  const file = await readReceiptBody(c.req.raw, declaredType)
  if ('status' in file) return fileRefused(c, sender, file)
  try {
    const result = await copyOf(c.env, person).receiveReceipt(
      person,
      connectionId,
      expectedId,
      file,
    )
    return result.status === 'refused' ? refused(c, sender, result) : result
  } catch (error) {
    if (isHistoryTooLong(error)) return historyTooLong(c, sender)
    if (!isForTheAi(error)) throw error
    if (error.name === 'EditingEndedError') return c.json(CANNOT_EDIT, 403)
    if (error.name !== 'InvalidEditError') throw error
    // Here, it only means that devices kept syncing.
    return c.json({ error: error.message, code: 'busy' }, 503, { 'Retry-After': '60' })
  }
}

aiRoutes.put('/uploads/:token', async (c) => {
  if (!c.env.RECEIPTS) return c.json(RECEIPTS_OFF, 404)
  const link = await readUploadLink(c.env.JWT_SECRET, c.req.param('token'))
  if (!link) return c.json(BAD_LINK, 404)
  try {
    const received = await receiveFile(c, { ...link, declaredType: null })
    if (received instanceof Response) return received
    return c.json({ ...received, receipt_storage: await receiptStorage(c.env, link.userId) })
  } catch (error) {
    logFailure(c, error)
    return c.json({ error: 'Something went wrong. Send the file to the same link again.' }, 500)
  }
})

aiRoutes.get('/expected/:batch', requireAuth, async (c) => {
  const person = await findPerson(c.env.DB, c.get('userId'))
  if (!person) return batchNotFound(c)
  try {
    const found = await copyOf(c.env, person).waitingReceipts(person, c.req.param('batch'))
    return found ? c.json(found) : batchNotFound(c)
  } catch (error) {
    if (isHistoryTooLong(error)) return historyTooLong(c, 'waiting')
    throw error
  }
})

aiRoutes.put('/expected/:id/file', requireAuth, async (c) => {
  if (!c.env.RECEIPTS) return c.json(RECEIPTS_OFF, 404)
  const received = await receiveFile(c, {
    userId: c.get('userId'),
    connectionId: null,
    expectedId: c.req.param('id'),
    declaredType: c.req.header('Content-Type'),
  })
  return received instanceof Response ? received : c.json(received)
})
