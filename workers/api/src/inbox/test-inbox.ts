import { createTestAi, useRealCopies, type TestAi } from '../ai/test-mcp.js'
import type { AiBindings } from '../ai/setup.js'
import type { InboxBindings } from './setup.js'
import {
  createTestBrowser,
  createTestImages,
  type TestBrowser,
  type TestImages,
} from './test-media.js'

export interface TestInbox {
  env: InboxBindings & AiBindings
  db: D1Database
  r2: TestAi['r2']
  images: TestImages
  browser: TestBrowser
}

/** A server with everything that the inbox needs, and with real copies for connected AIs. */
export function createTestInbox(): TestInbox {
  const { env, db, r2 } = createTestAi()
  useRealCopies(env)
  const images = createTestImages()
  const browser = createTestBrowser()
  return {
    env: { ...env, RECEIPTS: r2.bucket, IMAGES: images.images, BROWSER: browser.browser },
    db,
    r2,
    images,
    browser,
  }
}
