import type { Context } from 'hono'
import { createMiddleware } from 'hono/factory'
import type { AppEnv } from '../types.js'

export const TOO_MANY_TRIES = 'Too many tries. Wait a minute, then try again.'

export async function isOverSignInLimit(c: Context<AppEnv>): Promise<boolean> {
  const limiter = c.env.SIGN_IN_LIMITER
  const ip = c.req.header('CF-Connecting-IP')
  if (!limiter || !ip) return false
  const { success } = await limiter.limit({ key: `${c.req.path}:${ip}` })
  return !success
}

export const limitSignIn = createMiddleware<AppEnv>(async (c, next) => {
  if (await isOverSignInLimit(c)) {
    return c.json({ error: TOO_MANY_TRIES }, 429)
  }
  await next()
})
