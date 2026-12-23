import { OAuthProvider } from '@cloudflare/workers-oauth-provider'
import { serveMcp, type AiProps } from './ai/mcp-handler.js'
import { aiIsSetUp, type AiBindings } from './ai/setup.js'
import app from './index.js'
import { isOverLimit, TOO_MANY_TRIES } from './middleware/sign-in-limit.js'
import type { Bindings } from './types.js'

export { AiLedger } from './ai/ai-ledger.js'

const REGISTER_PATH = '/oauth/register'
const REFRESH_TOKEN_SECONDS = 90 * 24 * 60 * 60
const PURGE_CURSOR_KEY = 'purge-cursor'
const PURGE_BATCH = 100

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
    resourceMetadata: { resource: `${apiUrl}/mcp`, authorization_servers: [apiUrl] },
  })
}

function providerFor(env: AiBindings): OAuthProvider<AiBindings> {
  provider ??= createProvider(env.API_URL)
  return provider
}

const isRegistration = (request: Request): boolean =>
  request.method === 'POST' && new URL(request.url).pathname === REGISTER_PATH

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
      return Response.json(
        { error: 'temporarily_unavailable', error_description: TOO_MANY_TRIES },
        { status: 429 },
      )
    }
    return providerFor(env).fetch(request, env, ctx)
  },

  async scheduled(event: ScheduledController, env: Bindings): Promise<void> {
    try {
      await app.scheduled(event, env)
    } finally {
      if (aiIsSetUp(env)) await purgeOldAccess(env)
    }
  },
} satisfies ExportedHandler<Bindings>
