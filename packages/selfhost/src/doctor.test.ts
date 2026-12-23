import { describe, it, expect } from 'vitest'
import { runDoctor, type CheckResult } from './doctor.js'
import { CliError } from './errors.js'
import type { SelfhostState } from './state.js'
import { FakeWrangler, createFakeFetch } from './test-fakes.js'

const APP = 'https://pancakemaker-abc.pages.dev'
const API = 'https://pancakemaker-api.me.workers.dev'

const STATE: SelfhostState = {
  version: 1,
  accountId: 'acc-1',
  workerName: 'pancakemaker-api',
  databaseName: 'pancakemaker',
  databaseId: 'uuid-pancakemaker',
  pagesProject: 'pancakemaker',
  appUrl: APP,
  apiUrl: API,
  emailEnabled: false,
  setupComplete: true,
}

interface Site {
  allowedOrigin?: string
  bundle?: string
  apiDown?: boolean
}

function siteFetch(site: Site = {}) {
  return createFakeFetch((url, init) => {
    if (url === `${API}/health`) {
      if (site.apiDown) throw new TypeError('fetch failed')
      if (init?.method === 'OPTIONS') {
        return new Response(null, {
          status: 204,
          headers: { 'Access-Control-Allow-Origin': site.allowedOrigin ?? APP },
        })
      }
      return new Response('{"status":"ok"}')
    }
    if (url === APP) {
      return new Response('<script type="module" crossorigin src="/assets/index-abc.js"></script>')
    }
    if (url === `${APP}/assets/index-abc.js`) {
      return new Response(site.bundle ?? `const API_URL="${API}"`)
    }
    return new Response('', { status: 404 })
  })
}

function healthyWrangler(): FakeWrangler {
  const wrangler = new FakeWrangler()
  wrangler.secrets.set('pancakemaker-api', new Set(['JWT_SECRET']))
  return wrangler
}

function check(results: CheckResult[], name: string): CheckResult | undefined {
  return results.find((result) => result.name === name)
}

describe('runDoctor', () => {
  it('reports only the missing settings when setup hasn’t run', async () => {
    // #when
    const results = await runDoctor({
      wrangler: healthyWrangler(),
      fetch: siteFetch(),
      loadState: async () => null,
    })

    // #then
    expect(results).toEqual([{ name: 'Settings exist', ok: false, fix: 'Run npm run setup' }])
  })

  it('explains a damaged settings file instead of crashing', async () => {
    // #when
    const results = await runDoctor({
      wrangler: healthyWrangler(),
      fetch: siteFetch(),
      loadState: async () => {
        throw new CliError(
          '.selfhost.json isn’t valid: it isn’t valid JSON.',
          'Fix it or delete it.',
        )
      },
    })

    // #then
    expect(results[0].detail).toBe(
      '.selfhost.json isn’t valid: it isn’t valid JSON. Fix it or delete it.',
    )
  })

  it('passes every check on a healthy install', async () => {
    // #when
    const results = await runDoctor({
      wrangler: healthyWrangler(),
      fetch: siteFetch(),
      loadState: async () => STATE,
    })

    // #then
    expect(results.every((result) => result.ok)).toBe(true)
  })

  it('flags an API that doesn’t accept the app’s address', async () => {
    // #when
    const results = await runDoctor({
      wrangler: healthyWrangler(),
      fetch: siteFetch({ allowedOrigin: 'https://pancakemaker.com' }),
      loadState: async () => STATE,
    })

    // #then
    expect(check(results, 'API accepts the app')?.ok).toBe(false)
  })

  it('flags pending migrations', async () => {
    // #given
    const wrangler = healthyWrangler()
    wrangler.pendingMigrations = true

    // #when
    const results = await runDoctor({ wrangler, fetch: siteFetch(), loadState: async () => STATE })

    // #then
    expect(check(results, 'Migrations applied')?.ok).toBe(false)
  })

  it('flags a missing sign-in secret', async () => {
    // #when
    const results = await runDoctor({
      wrangler: new FakeWrangler(),
      fetch: siteFetch(),
      loadState: async () => STATE,
    })

    // #then
    expect(check(results, 'Sign-in secret set')?.ok).toBe(false)
  })

  it('flags email that is on without a Resend key', async () => {
    // #when
    const results = await runDoctor({
      wrangler: healthyWrangler(),
      fetch: siteFetch(),
      loadState: async () => ({
        ...STATE,
        emailEnabled: true,
        emailFrom: 'Ledger <s@example.org>',
      }),
    })

    // #then
    expect(check(results, 'Email configured')?.ok).toBe(false)
  })

  it('flags a frontend built for a different API', async () => {
    // #when
    const results = await runDoctor({
      wrangler: healthyWrangler(),
      fetch: siteFetch({ bundle: 'const API_URL="https://api.pancakemaker.com"' }),
      loadState: async () => STATE,
    })

    // #then
    expect(check(results, 'Frontend uses this API')?.ok).toBe(false)
  })

  it('reports an unreachable API as a failed check', async () => {
    // #when
    const results = await runDoctor({
      wrangler: healthyWrangler(),
      fetch: siteFetch({ apiDown: true }),
      loadState: async () => STATE,
    })

    // #then
    expect(check(results, 'API is up')).toEqual({
      name: 'API is up',
      ok: false,
      fix: 'Run npm run setup',
      detail: 'fetch failed',
    })
  })

  it('says setup hasn’t finished for a half-finished install', async () => {
    // #when
    const results = await runDoctor({
      wrangler: healthyWrangler(),
      fetch: siteFetch(),
      loadState: async () => ({ ...STATE, setupComplete: undefined }),
    })

    // #then
    expect(results).toEqual([
      { name: 'Settings exist', ok: true },
      { name: 'Setup finished', ok: false, fix: 'Run npm run setup to finish it' },
    ])
  })

  it('shows wrangler’s error when a check can’t run', async () => {
    // #given
    const wrangler = healthyWrangler()
    wrangler.hasPendingMigrations = async () => {
      throw new CliError(
        'wrangler d1 migrations list failed.',
        'Authentication error [code: 10000]',
      )
    }

    // #when
    const results = await runDoctor({ wrangler, fetch: siteFetch(), loadState: async () => STATE })

    // #then
    expect(check(results, 'Migrations applied')?.detail).toContain('Authentication error')
  })

  it('checks receipts only when they are on', async () => {
    // #given
    const state = { ...STATE, receiptsBucket: 'pancakemaker-receipts', receiptScanning: true }

    // #when
    const off = await runDoctor({
      wrangler: healthyWrangler(),
      fetch: siteFetch(),
      loadState: async () => STATE,
    })
    const on = await runDoctor({
      wrangler: healthyWrangler(),
      fetch: siteFetch(),
      loadState: async () => state,
    })

    // #then
    expect(check(off, 'Receipt storage exists')).toBeUndefined()
    expect(check(on, 'Receipt storage exists')?.ok).toBe(false)
    expect(check(on, 'API can store receipts')?.ok).toBe(false)
    expect(check(on, 'Receipt scanning has a key')?.ok).toBe(false)
  })

  it('passes the receipt checks when storage and the key are in place', async () => {
    // #given
    const wrangler = healthyWrangler()
    wrangler.buckets.add('pancakemaker-receipts')
    wrangler.secrets.set('pancakemaker-api', new Set(['JWT_SECRET', 'ANTHROPIC_API_KEY']))
    const site = siteFetch()
    const fetch = createFakeFetch((url, init) =>
      url === `${API}/health` && init?.method !== 'OPTIONS'
        ? new Response('{"status":"ok","receipts":true}')
        : site(url, init),
    )

    // #when
    const results = await runDoctor({
      wrangler,
      fetch,
      loadState: async () => ({
        ...STATE,
        receiptsBucket: 'pancakemaker-receipts',
        receiptScanning: true,
      }),
    })

    // #then
    expect(results.every((result) => result.ok)).toBe(true)
  })

  describe('with the AI connection', () => {
    const AI_CHECKS = [
      'AI connection storage exists',
      'API has the AI connection',
      'AI apps get the right address',
    ]
    const AI_STATE: SelfhostState = { ...STATE, aiConnection: true, aiNamespaceId: 'kv-1' }

    interface AiSite {
      namespaces?: { id: string; title: string }[]
      health?: object
      resource?: Response
    }

    async function diagnose(
      state: SelfhostState,
      {
        namespaces = [{ id: 'kv-1', title: 'pancakemaker-api-ai-access' }],
        health = { status: 'ok', ai: true },
        resource = Response.json({ resource: `${API}/mcp` }),
      }: AiSite = {},
    ): Promise<CheckResult[]> {
      const wrangler = healthyWrangler()
      wrangler.namespaces = namespaces
      const site = siteFetch()
      const fetch = createFakeFetch((url, init) => {
        if (url === `${API}/health` && init?.method !== 'OPTIONS') return Response.json(health)
        if (url === `${API}/.well-known/oauth-protected-resource/mcp`) return resource
        return site(url, init)
      })
      return runDoctor({ wrangler, fetch, loadState: async () => state })
    }

    it.each([undefined, false])('runs none of its checks when it is %s', async (aiConnection) => {
      // #when
      const names = (await diagnose({ ...AI_STATE, aiConnection })).map((result) => result.name)

      // #then
      expect(names.filter((name) => AI_CHECKS.includes(name))).toEqual([])
    })

    it.each<[string, boolean | undefined, object]>([
      ['off', false, { status: 'ok', ai: false }],
      ['never turned on', undefined, { status: 'ok', ai: false }],
      ['never turned on, with an older API', undefined, { status: 'ok' }],
    ])('passes when it is %s and the API agrees', async (_, aiConnection, health) => {
      // #when
      const results = await diagnose({ ...STATE, aiConnection }, { health })

      // #then
      expect(check(results, 'AI connection is off')).toEqual({
        name: 'AI connection is off',
        ok: true,
      })
    })

    it.each([undefined, false])(
      'fails when the API still has it and the settings say %s',
      async (aiConnection) => {
        // #when
        const failed = (await diagnose({ ...STATE, aiConnection })).filter((result) => !result.ok)

        // #then
        expect(failed).toEqual([
          { name: 'AI connection is off', ok: false, fix: 'Run npm run setup' },
        ])
      },
    )

    it('doesn’t check that it is off when it is on', async () => {
      // #when
      const results = await diagnose(AI_STATE)

      // #then
      expect(check(results, 'AI connection is off')).toBeUndefined()
    })

    it('passes when everything is in place', async () => {
      // #when
      const results = await diagnose(AI_STATE)

      // #then
      expect(results.filter((result) => AI_CHECKS.includes(result.name))).toEqual(
        AI_CHECKS.map((name) => ({ name, ok: true })),
      )
      expect(results.every((result) => result.ok)).toBe(true)
    })

    it.each<[string, AiSite]>([
      [
        'AI connection storage exists',
        { namespaces: [{ id: 'kv-2', title: 'pancakemaker-api-ai-access' }] },
      ],
      ['API has the AI connection', { health: { status: 'ok', ai: false } }],
      [
        'AI apps get the right address',
        { resource: Response.json({ resource: 'https://old.example.com/mcp' }) },
      ],
      ['AI apps get the right address', { resource: new Response('', { status: 404 }) }],
    ])('fails only “%s” when that is wrong', async (name, site) => {
      // #when
      const failed = (await diagnose(AI_STATE, site)).filter((result) => !result.ok)

      // #then
      expect(failed).toEqual([expect.objectContaining({ name, fix: 'Run npm run setup' })])
    })
  })
})
