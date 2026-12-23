import type { Context } from 'hono'
import { createMiddleware } from 'hono/factory'
import type { AppEnv, Bindings } from '../types.js'

export const TOO_MANY_TRIES = 'Too many tries. Wait a minute, then try again.'

export async function isOverLimit(env: Bindings, path: string, headers: Headers): Promise<boolean> {
  const limiter = env.SIGN_IN_LIMITER
  const ip = headers.get('CF-Connecting-IP')
  if (!limiter || !ip) return false
  const { success } = await limiter.limit({ key: `${path}:${ip}` })
  return !success
}

export function isOverSignInLimit(c: Context<AppEnv>): Promise<boolean> {
  return isOverLimit(c.env, c.req.path, c.req.raw.headers)
}

export const limitSignIn = createMiddleware<AppEnv>(async (c, next) => {
  if (await isOverSignInLimit(c)) {
    return c.json({ error: TOO_MANY_TRIES }, 429)
  }
  await next()
})
