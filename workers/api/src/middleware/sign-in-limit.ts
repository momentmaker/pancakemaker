import { createMiddleware } from 'hono/factory'
import type { AppEnv } from '../types.js'

export const limitSignIn = createMiddleware<AppEnv>(async (c, next) => {
  const limiter = c.env.SIGN_IN_LIMITER
  const ip = c.req.header('CF-Connecting-IP')
  if (limiter && ip) {
    const { success } = await limiter.limit({ key: `${c.req.path}:${ip}` })
    if (!success) {
      return c.json({ error: 'Too many tries. Wait a minute, then try again.' }, 429)
    }
  }
  await next()
})
