import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { aiIsSetUp } from './ai/setup.js'
import type { AppEnv } from './types.js'
import { aiRoutes } from './routes/ai.js'
import { authRoutes } from './routes/auth.js'
import { authorizeRoutes } from './routes/authorize.js'
import { syncRoutes } from './routes/sync.js'
import { receiptRoutes } from './routes/receipts.js'
import { eraseDeletedReceipts } from './lib/receipt-cleanup.js'

const app = new Hono<AppEnv>()

app.use(
  '/*',
  cors({
    origin: (origin, c) => {
      const appUrl = c.env?.APP_URL || 'http://localhost:5173'
      if (
        origin === appUrl ||
        origin === 'http://localhost:5173' ||
        origin === 'http://localhost:5174'
      ) {
        return origin
      }
      return appUrl
    },
    allowMethods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    allowHeaders: ['Content-Type', 'Authorization'],
  }),
)

app.get('/health', (c) =>
  c.json({ status: 'ok', receipts: Boolean(c.env?.RECEIPTS), ai: aiIsSetUp(c.env) }),
)

app.route('/auth', authRoutes)
app.route('/authorize', authorizeRoutes)
app.route('/sync', syncRoutes)
app.route('/receipts', receiptRoutes)
app.route('/ai', aiRoutes)

async function scheduled(_event: ScheduledController, env: AppEnv['Bindings']): Promise<void> {
  await eraseDeletedReceipts(env, new Date())
}

export type { AppEnv }
export default Object.assign(app, { scheduled })
