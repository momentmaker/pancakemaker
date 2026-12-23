import type { OAuthHelpers } from '@cloudflare/workers-oauth-provider'
import { Hono } from 'hono'
import { disconnect, listConnections } from '../ai/connections.js'
import { readReceiptLink } from '../ai/receipt-links.js'
import { aiIsSetUp, type AiBindings } from '../ai/setup.js'
import { findKeptFile, receiptFileResponse, receiptKey } from '../lib/receipt-files.js'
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
