import {
  OAuthError,
  OAuthProvider,
  type TokenExchangeCallbackOptions,
} from '@cloudflare/workers-oauth-provider'
import { eraseOldBatches } from './ai/batches.js'
import { isConnected } from './ai/connections.js'
import { eraseOldExpected } from './ai/expected-receipts.js'
import { serveMcp, type AiProps } from './ai/mcp-handler.js'
import { aiIsSetUp, type AiBindings } from './ai/setup.js'
import app from './index.js'
import { eraseOldEmails } from './inbox/inbox-record.js'
import { receiveEmail } from './inbox/receive-email.js'
import { isOverLimit, TOO_MANY_TRIES } from './middleware/sign-in-limit.js'
import type { Bindings } from './types.js'

export { AiLedger } from './ai/ai-ledger.js'

const REGISTER_PATH = '/oauth/register'
const REFRESH_TOKEN_SECONDS = 90 * 24 * 60 * 60
const RETRY_SECONDS = '60'
const PURGE_CURSOR_KEY = 'purge-cursor'
const PURGE_BATCH = 100

// The library ends the grant on invalid_grant, so a failed check has to say something else.
async function refuseIfDisconnected({
  env,
  props,
}: TokenExchangeCallbackOptions<AiBindings>): Promise<void> {
  const { userId, connectionId } = props as AiProps
  let connected: boolean
  try {
    connected = await isConnected(env.DB, userId, connectionId, new Date())
  } catch (error) {
    const name = error instanceof Error ? error.name : 'unknown'
    console.error('Checking an AI connection failed', { error: name })
    throw new OAuthError('temporarily_unavailable', {
      description: 'Try again in a minute',
      statusCode: 503,
      headers: { 'Retry-After': RETRY_SECONDS },
    })
  }
  if (!connected) throw new OAuthError('invalid_grant', { description: 'Disconnected' })
}

let provider: OAuthProvider<AiBindings> | undefined

function createProvider(apiUrl: string): OAuthProvider<AiBindings> {
  return new OAuthProvider<AiBindings>({
    apiRoute: '/mcp',
    apiHandler: {
      fetch: (request: Request, env: AiBindings, ctx: ExecutionContext) =>
        serveMcp(request, env, ctx.props as AiProps),
    },
    defaultHandler: { fetch: app.fetch },
    authorizeEndpoint: '/authorize',
    tokenEndpoint: '/oauth/token',
    clientRegistrationEndpoint: REGISTER_PATH,
    scopesSupported: ['read', 'edit'],
    requiredScopes: ['read'],
    clientIdMetadataDocumentEnabled: true,
    refreshTokenTTL: REFRESH_TOKEN_SECONDS,
    refreshTokenIdleTTL: REFRESH_TOKEN_SECONDS,
    tokenExchangeCallback: refuseIfDisconnected,
    resourceMetadata: { resource: `${apiUrl}/mcp`, authorization_servers: [apiUrl] },
  })
}

function providerFor(env: AiBindings): OAuthProvider<AiBindings> {
  provider ??= createProvider(env.API_URL)
  return provider
}

const isRegistration = (request: Request): boolean =>
  request.method === 'POST' && new URL(request.url).pathname === REGISTER_PATH

// The library sends these on this route, but doesn't offer them for our own answers.
function corsHeaders(request: Request): Record<string, string> {
  const origin = request.headers.get('Origin')
  if (!origin) return {}
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': '*',
    'Access-Control-Allow-Headers': 'Authorization, *',
    'Access-Control-Max-Age': '86400',
    'Access-Control-Expose-Headers': 'WWW-Authenticate, Retry-After',
    Vary: 'Origin',
  }
}

const tooManyRegistrations = (request: Request): Response =>
  Response.json(
    { error: 'temporarily_unavailable', error_description: TOO_MANY_TRIES },
    { status: 429, headers: { ...corsHeaders(request), 'Retry-After': RETRY_SECONDS } },
  )

// Each run checks one batch and leaves its place for the next.
async function purgeOldAccess(env: AiBindings): Promise<void> {
  const cursor = (await env.OAUTH_KV.get(PURGE_CURSOR_KEY)) ?? undefined
  const result = await providerFor(env).purgeExpiredData(env, { batchSize: PURGE_BATCH, cursor })
  if (result.cursor) await env.OAUTH_KV.put(PURGE_CURSOR_KEY, result.cursor)
  else await env.OAUTH_KV.delete(PURGE_CURSOR_KEY)
}

export default {
  async fetch(request: Request, env: Bindings, ctx: ExecutionContext): Promise<Response> {
    if (!aiIsSetUp(env)) return app.fetch(request, env, ctx)
    if (isRegistration(request) && (await isOverLimit(env, REGISTER_PATH, request.headers))) {
      return tooManyRegistrations(request)
    }
    return providerFor(env).fetch(request, env, ctx)
  },

  async email(message: ForwardableEmailMessage, env: Bindings): Promise<void> {
    await receiveEmail(message, env, new Date())
  },

  async scheduled(event: ScheduledController, env: Bindings): Promise<void> {
    const now = new Date()
    const cleanUps = [
      app.scheduled(event, env),
      eraseOldBatches(env.DB, now),
      eraseOldExpected(env.DB, now),
      eraseOldEmails(env.DB, now),
    ]
    if (aiIsSetUp(env)) cleanUps.push(purgeOldAccess(env))
    const errors = (await Promise.allSettled(cleanUps)).flatMap((result) =>
      result.status === 'rejected' ? [result.reason as unknown] : [],
    )
    if (errors.length === 1) throw errors[0]
    // Cloudflare's log shows only the message, so it names every error.
    if (errors.length > 1) throw new AggregateError(errors, errors.map(String).join('; '))
  },
} satisfies ExportedHandler<Bindings>
