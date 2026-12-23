import {
  AuthorizationError,
  CimdFetchError,
  type ConsentDescription,
  type OAuthHelpers,
} from '@cloudflare/workers-oauth-provider'
import { Hono, type Context } from 'hono'
import { isValidEmail } from '@pancakemaker/shared'
import { addConnection, disconnect, type AiAccess } from '../ai/connections.js'
import { checkSignInCode, CODE_LOCKED, markCodeUsed } from '../lib/sign-in-code.js'
import { emailSignInCode } from '../lib/sign-in-email.js'
import { isOverSignInLimit, TOO_MANY_TRIES } from '../middleware/sign-in-limit.js'
import type { AppEnv } from '../types.js'
import { consentPage, noticePage, type PageMessage } from './authorize-page.js'

const NO_MATCH = 'That email and code don’t match. Check both, or get a new code.'
const MAX_NAME_LENGTH = 100
const MAX_STORED_HOST_LENGTH = 200
const INVISIBLE_CHARACTERS = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu

interface SubmittedForm {
  handle: string
  query: string
  decision: string
  email: string
  code: string
  access: AiAccess
}

type SignIn = { ok: true; userId: string } | { ok: false; message: string }

async function readForm(c: Context<AppEnv>): Promise<SubmittedForm> {
  const body = await c.req.parseBody()
  const text = (name: string): string => {
    const value = body[name]
    return typeof value === 'string' ? value : ''
  }
  return {
    handle: text('handle'),
    query: text('query'),
    decision: text('decision'),
    email: text('email').trim().toLowerCase(),
    code: text('code').trim(),
    access: text('access') === 'edit' ? 'edit' : 'read',
  }
}

/** The name as shown and stored, without characters that could disguise it. */
function displayName(details: ConsentDescription): string {
  const visible = details.clientName.replace(INVISIBLE_CHARACTERS, '').trim() || details.clientId
  const characters = [...visible]
  return characters.length > MAX_NAME_LENGTH
    ? `${characters.slice(0, MAX_NAME_LENGTH - 1).join('')}…`
    : visible
}

async function htmlResponse(
  render: (nonce: string) => ReturnType<typeof noticePage>,
  status: number,
  headers = new Headers(),
): Promise<Response> {
  const nonce = crypto.randomUUID()
  headers.append(
    'Content-Security-Policy',
    `default-src 'none'; style-src 'nonce-${nonce}'; frame-ancestors 'none'; base-uri 'none'`,
  )
  headers.set('Content-Type', 'text/html; charset=UTF-8')
  headers.set('Cache-Control', 'no-store')
  headers.set('Referrer-Policy', 'no-referrer')
  return new Response(String(await render(nonce)), { status, headers })
}

function redirectResponse(headers: Headers): Response {
  headers.set('Cache-Control', 'no-store')
  headers.set('Referrer-Policy', 'no-referrer')
  return new Response(null, { status: 302, headers })
}

const startAgainPage = (): Promise<Response> =>
  htmlResponse(
    (nonce) =>
      noticePage(
        'This connection can’t go ahead',
        'The request isn’t valid, or this page was open too long or already used. Close this page and start again from your AI app.',
        nonce,
      ),
    400,
  )

const canEmailCode = (env: AppEnv['Bindings']): boolean =>
  Boolean(env.RESEND_API_KEY && env.EMAIL_FROM)

async function openConsent(
  c: Context<AppEnv>,
  oauth: OAuthHelpers,
  request: Request,
  entered: { email: string; access: AiAccess } = { email: '', access: 'read' },
  message?: PageMessage,
  status = 200,
): Promise<Response> {
  const authRequest = await oauth.parseAuthRequest(request)
  const details = await oauth.describeConsent(authRequest)
  const { handle, headers } = await oauth.beginConsent(authRequest)
  return htmlResponse(
    (nonce) =>
      consentPage(
        {
          ...entered,
          details,
          name: displayName(details),
          handle,
          query: new URL(request.url).search,
          canEmailCode: canEmailCode(c.env),
          message,
        },
        nonce,
      ),
    status,
    headers,
  )
}

function originalRequest(c: Context<AppEnv>, query: string): Request {
  const url = new URL('/authorize', c.req.url)
  url.search = query
  return new Request(url)
}

/** Never creates an account, and gives one answer for everything but a locked code. */
async function signInToConnect(db: D1Database, email: string, code: string): Promise<SignIn> {
  const checked = await checkSignInCode(db, email, code)
  if (!checked.ok) {
    return { ok: false, message: checked.error === CODE_LOCKED ? CODE_LOCKED : NO_MATCH }
  }
  const userId = await findUserId(db, checked.row.email)
  if (!userId || !(await markCodeUsed(db, checked.row.id))) {
    return { ok: false, message: NO_MATCH }
  }
  return { ok: true, userId }
}

async function findUserId(db: D1Database, email: string): Promise<string | undefined> {
  const user = await db
    .prepare('SELECT id FROM users WHERE email = ?')
    .bind(email)
    .first<{ id: string }>()
  return user?.id
}

async function emailCodeToAccount(env: AppEnv['Bindings'], email: string): Promise<void> {
  const { RESEND_API_KEY: apiKey, EMAIL_FROM: from, APP_URL: appUrl } = env
  if (!apiKey || !from) return
  try {
    if (await findUserId(env.DB, email)) {
      await emailSignInCode(env.DB, { apiKey, from, appUrl }, email)
    }
  } catch {
    // The error can hold the address and the provider's answer, so it isn't logged.
    console.error('Sending a sign-in code from the approval page failed')
  }
}

async function approve(
  c: Context<AppEnv>,
  oauth: OAuthHelpers,
  form: SubmittedForm,
  userId: string,
): Promise<Response> {
  const scope = form.access === 'edit' ? ['read', 'edit'] : ['read']
  const { request, headers } = await oauth.approveConsent(c.req.raw, form.handle, { scope })
  const details = await oauth.describeConsent(request)
  const connectionId = crypto.randomUUID()
  await addConnection(c.env.DB, {
    id: connectionId,
    userId,
    clientId: details.clientId,
    clientName: displayName(details),
    redirectHost: details.redirectHost.slice(0, MAX_STORED_HOST_LENGTH),
    access: form.access,
    now: new Date(),
  })
  try {
    const { redirectTo } = await oauth.completeAuthorization({
      request,
      userId,
      metadata: { connectionId },
      scope,
      props: { userId, connectionId },
    })
    headers.set('Location', redirectTo)
  } catch (error) {
    await disconnect(c.env.DB, userId, connectionId, new Date())
    throw error
  }
  return redirectResponse(headers)
}

export const authorizeRoutes = new Hono<AppEnv>()

authorizeRoutes.onError((error) => {
  if (error instanceof AuthorizationError || error instanceof CimdFetchError) {
    return startAgainPage()
  }
  throw error
})

authorizeRoutes.get('/', async (c) => {
  const oauth = c.env.OAUTH_PROVIDER
  if (!oauth) return c.notFound()
  return openConsent(c, oauth, c.req.raw)
})

authorizeRoutes.post('/', async (c) => {
  const oauth = c.env.OAUTH_PROVIDER
  if (!oauth) return c.notFound()
  if (await isOverSignInLimit(c)) {
    return htmlResponse((nonce) => noticePage('Please wait', TOO_MANY_TRIES, nonce), 429)
  }

  const form = await readForm(c)
  const showAgain = (message: PageMessage, status: number): Promise<Response> =>
    openConsent(c, oauth, originalRequest(c, form.query), form, message, status)

  if (form.decision === 'cancel') {
    const { headers } = await oauth.denyConsent(c.req.raw, form.handle)
    return redirectResponse(headers)
  }

  if (form.decision === 'email' && canEmailCode(c.env)) {
    if (!isValidEmail(form.email)) {
      return showAgain({ kind: 'error', text: 'Enter your Pancakemaker email first.' }, 400)
    }
    const page = await showAgain(
      { kind: 'info', text: 'If that email has an account, a code is on its way.' },
      200,
    )
    c.executionCtx.waitUntil(emailCodeToAccount(c.env, form.email))
    return page
  }

  if (form.decision !== 'connect') return startAgainPage()

  if (!form.email || !form.code) {
    return showAgain({ kind: 'error', text: 'Enter your email and your sign-in code.' }, 400)
  }
  const signIn = await signInToConnect(c.env.DB, form.email, form.code)
  if (!signIn.ok) return showAgain({ kind: 'error', text: signIn.message }, 401)
  return approve(c, oauth, form, signIn.userId)
})
