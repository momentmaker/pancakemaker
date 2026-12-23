import { CliError } from './errors.js'
import type { SelfhostState } from './state.js'
import type { Wrangler } from './wrangler.js'

export interface CheckResult {
  name: string
  ok: boolean
  fix?: string
  detail?: string
}

export interface DoctorDeps {
  wrangler: Wrangler
  fetch: typeof fetch
  loadState: () => Promise<SelfhostState | null>
}

const SETTINGS = 'Settings exist'
const RUN_SETUP = 'Run npm run setup'

function errorMessage(error: unknown): string {
  if (error instanceof CliError && error.hint) return `${error.message} ${error.hint}`
  return error instanceof Error ? error.message : String(error)
}

function fail(name: string, fix: string, detail?: string): CheckResult {
  return detail === undefined ? { name, ok: false, fix } : { name, ok: false, fix, detail }
}

async function check(
  name: string,
  fix: string,
  test: () => Promise<boolean>,
): Promise<CheckResult> {
  try {
    return (await test()) ? { name, ok: true } : fail(name, fix)
  } catch (error) {
    return fail(name, fix, errorMessage(error))
  }
}

export async function frontendUsesApi(
  fetchFn: typeof fetch,
  appUrl: string,
  apiUrl: string,
): Promise<boolean> {
  const html = await (await fetchFn(appUrl)).text()
  const scripts = [...html.matchAll(/<script[^>]+src="([^"]+)"/g)].map((match) =>
    new URL(match[1], appUrl).toString(),
  )
  for (const src of scripts) {
    if ((await (await fetchFn(src)).text()).includes(apiUrl)) return true
  }
  return false
}

async function readJson<T>(fetchFn: typeof fetch, url: string): Promise<Partial<T>> {
  return (await (await fetchFn(url)).json()) as Partial<T>
}

export async function runDoctor(deps: DoctorDeps): Promise<CheckResult[]> {
  let saved: SelfhostState | null
  try {
    saved = await deps.loadState()
  } catch (error) {
    return [fail(SETTINGS, RUN_SETUP, errorMessage(error))]
  }
  if (!saved) {
    return [fail(SETTINGS, RUN_SETUP)]
  }
  if (!saved.setupComplete || !saved.apiUrl || !saved.appUrl) {
    return [{ name: SETTINGS, ok: true }, fail('Setup finished', 'Run npm run setup to finish it')]
  }
  const state = saved
  const apiUrl = saved.apiUrl
  const appUrl = saved.appUrl

  let secretNames: Promise<string[]> | undefined
  const getSecrets = () => (secretNames ??= deps.wrangler.listSecrets(state.workerName))

  const results: CheckResult[] = [{ name: SETTINGS, ok: true }]
  results.push(
    await check('Logged in to the right account', 'Run npx wrangler login', async () => {
      const who = await deps.wrangler.whoami()
      return who.loggedIn && who.accounts.some((account) => account.id === state.accountId)
    }),
  )
  deps.wrangler.useAccount(state.accountId)

  results.push(
    await check('API is up', RUN_SETUP, async () => (await deps.fetch(`${apiUrl}/health`)).ok),
  )
  results.push(
    await check(
      'API accepts the app',
      `The API doesn’t allow ${appUrl}. Run npm run setup (add --app-url for a custom domain).`,
      async () => {
        const res = await deps.fetch(`${apiUrl}/health`, {
          method: 'OPTIONS',
          headers: { Origin: appUrl, 'Access-Control-Request-Method': 'GET' },
        })
        return res.headers.get('Access-Control-Allow-Origin') === appUrl
      },
    ),
  )
  results.push(
    await check(
      'Migrations applied',
      RUN_SETUP,
      async () => !(await deps.wrangler.hasPendingMigrations(state.databaseName)),
    ),
  )
  results.push(
    await check('Sign-in secret set', RUN_SETUP, async () =>
      (await getSecrets()).includes('JWT_SECRET'),
    ),
  )
  if (state.emailEnabled) {
    results.push(
      await check(
        'Email configured',
        'In your own terminal, run npm run setup -- --with-email --email-from "Name <address@yourdomain.com>". It asks for the Resend key without showing it.',
        async () => Boolean(state.emailFrom) && (await getSecrets()).includes('RESEND_API_KEY'),
      ),
    )
  }
  const { receiptsBucket } = state
  if (receiptsBucket) {
    results.push(
      await check('Receipt storage exists', RUN_SETUP, () =>
        deps.wrangler.bucketExists(receiptsBucket),
      ),
    )
    results.push(
      await check('API can store receipts', RUN_SETUP, async () => {
        const health = await readJson<{ receipts: boolean }>(deps.fetch, `${apiUrl}/health`)
        return health.receipts === true
      }),
    )
  }
  if (state.receiptScanning) {
    results.push(
      await check(
        'Receipt scanning has a key',
        'In your own terminal, run npm run setup -- --with-scanning. It asks for the Anthropic key without showing it.',
        async () => (await getSecrets()).includes('ANTHROPIC_API_KEY'),
      ),
    )
  }
  if (state.aiConnection) {
    results.push(
      await check('AI connection storage exists', RUN_SETUP, async () =>
        (await deps.wrangler.listKvNamespaces()).some(({ id }) => id === state.aiNamespaceId),
      ),
    )
    results.push(
      await check('API has the AI connection', RUN_SETUP, async () => {
        const health = await readJson<{ ai: boolean }>(deps.fetch, `${apiUrl}/health`)
        return health.ai === true
      }),
    )
    results.push(
      await check('AI apps get the right address', RUN_SETUP, async () => {
        const metadata = await readJson<{ resource: string }>(
          deps.fetch,
          `${apiUrl}/.well-known/oauth-protected-resource/mcp`,
        )
        return metadata.resource === `${apiUrl}/mcp`
      }),
    )
  } else {
    results.push(
      await check('AI connection is off', RUN_SETUP, async () => {
        const health = await readJson<{ ai: boolean }>(deps.fetch, `${apiUrl}/health`)
        return health.ai !== true
      }),
    )
  }
  results.push(await check('Frontend is up', RUN_SETUP, async () => (await deps.fetch(appUrl)).ok))
  results.push(
    await check('Frontend uses this API', 'Run npm run setup to rebuild the frontend', () =>
      frontendUsesApi(deps.fetch, appUrl, apiUrl),
    ),
  )
  return results
}
