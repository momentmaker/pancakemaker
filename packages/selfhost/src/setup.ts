import { isValidEmail } from '@pancakemaker/shared'
import type { CliOptions } from './args.js'
import { readCompatibilityDate, renderWorkerConfig } from './config.js'
import { CliError, MissingInputError } from './errors.js'
import type { Prompter } from './prompts.js'
import { createSignInLink, type SignInLink } from './sign-in.js'
import {
  resolveNames,
  type AiSettings,
  type ReceiptSettings,
  type ResourceNames,
  type SelfhostState,
} from './state.js'
import type { CloudflareAccount, Wrangler } from './wrangler.js'

const REQUIRED_NODE = { major: 22, minor: 12 }
const HEALTH_ATTEMPTS = 12
const HEALTH_DELAY_MS = 5_000
const LIST_ATTEMPTS = 12
const LIST_DELAY_MS = 5_000
const DEFAULT_BUCKET = 'pancakemaker-receipts'

export interface SetupFiles {
  loadState(): Promise<SelfhostState | null>
  saveState(state: SelfhostState): Promise<void>
  readWranglerToml(): Promise<string>
  writeWorkerConfig(content: string): Promise<void>
}

export interface SetupDeps {
  wrangler: Wrangler
  prompter: Prompter
  files: SetupFiles
  buildWeb: (apiUrl: string) => Promise<void>
  fetch: typeof fetch
  log: (line: string) => void
  now: () => Date
  sleep: (ms: number) => Promise<void>
  env: Record<string, string | undefined>
  nodeVersion: string
  webDist: string
  generateSecret: () => string
}

export interface SetupResult {
  appUrl: string
  apiUrl: string
  signInLink: SignInLink | null
  aiConnection: boolean
  aiTurnedOff: boolean
  warnings: string[]
}

export class StepError extends CliError {
  constructor(step: string, cause: unknown) {
    const message = cause instanceof Error ? cause.message : String(cause)
    super(`${step} failed: ${message}`, cause instanceof CliError ? cause.hint : undefined)
    this.name = 'StepError'
  }
}

type ReadySettings = SelfhostState & { databaseId: string; appUrl: string }

interface SetupAnswers {
  signInEmail: string | null
  emailEnabled: boolean
  emailFrom?: string
}

function requireNodeVersion(version: string): void {
  const [major, minor] = version.replace(/^v/, '').split('.').map(Number)
  const isEnough =
    major > REQUIRED_NODE.major || (major === REQUIRED_NODE.major && minor >= REQUIRED_NODE.minor)
  if (!isEnough) {
    const required = `${REQUIRED_NODE.major}.${REQUIRED_NODE.minor}`
    throw new CliError(
      `Pancakemaker needs Node ${required} or later, and this is Node ${version}. Install a newer Node, then run setup again.`,
    )
  }
}

async function askOrFail(
  prompter: Prompter,
  question: string,
  what: string,
  how: string,
): Promise<string> {
  if (!prompter.interactive) throw new MissingInputError(what, how)
  const answer = await prompter.ask(question)
  if (!answer) throw new MissingInputError(what, how)
  return answer
}

async function askSecretOrFail(
  prompter: Prompter,
  question: string,
  what: string,
  how: string,
): Promise<string> {
  if (!prompter.interactive) throw new MissingInputError(what, how)
  const answer = await prompter.askSecret(question)
  if (!answer) throw new MissingInputError(what, how)
  return answer
}

async function askYesNo(prompter: Prompter, question: string): Promise<boolean> {
  const answer = await prompter.ask(question)
  return answer.toLowerCase().startsWith('y')
}

function sameInstall(
  saved: SelfhostState | null,
  names: ResourceNames,
  options: CliOptions,
): SelfhostState | null {
  if (!saved) return null
  const sameNames =
    saved.workerName === names.workerName &&
    saved.databaseName === names.databaseName &&
    saved.pagesProject === names.pagesProject
  const sameAccount = options.accountId === undefined || options.accountId === saved.accountId
  return sameNames && sameAccount ? saved : null
}

async function collectAnswers(
  deps: SetupDeps,
  options: CliOptions,
  saved: SelfhostState | null,
  current: SelfhostState | null,
): Promise<SetupAnswers> {
  const unfinished = !current?.setupComplete
  const signInEmail =
    options.email ??
    (unfinished
      ? await askOrFail(
          deps.prompter,
          'Email you’ll sign in with: ',
          'the email you’ll sign in with',
          'Pass --email <address>.',
        )
      : null)
  if (signInEmail !== null && !isValidEmail(signInEmail.trim().toLowerCase())) {
    throw new CliError(`"${signInEmail}" is not a valid email address.`)
  }

  const emailEnabled =
    options.withEmail ||
    (saved?.emailEnabled ??
      (unfinished &&
        deps.prompter.interactive &&
        !options.yes &&
        (await askYesNo(
          deps.prompter,
          'Turn on email sign-in? It needs your own domain and a Resend account. Most people skip it. (y/N) ',
        ))))
  if (!emailEnabled) {
    return { signInEmail, emailEnabled: false }
  }

  const emailFrom =
    options.emailFrom ??
    saved?.emailFrom ??
    (await askOrFail(
      deps.prompter,
      'Sender address, for example Pancakemaker <signin@yourdomain.com>: ',
      'the sender address for sign-in emails',
      'Pass --email-from "Name <address@yourdomain.com>".',
    ))
  return { signInEmail, emailEnabled: true, emailFrom }
}

async function collectReceiptSettings(
  deps: SetupDeps,
  options: CliOptions,
  saved: SelfhostState | null,
  current: SelfhostState | null,
): Promise<ReceiptSettings> {
  const canAsk = !current?.setupComplete && deps.prompter.interactive && !options.yes
  const receipts =
    options.withReceipts ||
    options.withScanning ||
    saved?.receiptsBucket !== undefined ||
    (canAsk &&
      (await askYesNo(
        deps.prompter,
        'Keep receipts with your expenses? They’re stored in Cloudflare R2, which has a free allowance but has to be turned on in the dashboard and may ask for a payment method. (y/N) ',
      )))
  if (!receipts) return {}
  const scanning =
    options.withScanning ||
    saved?.receiptScanning ||
    (canAsk &&
      (await askYesNo(
        deps.prompter,
        'Read receipts automatically with Claude? It needs your own Anthropic API key, which is billed for each scan. (y/N) ',
      )))
  return {
    receiptsBucket: options.receiptsBucket ?? saved?.receiptsBucket ?? DEFAULT_BUCKET,
    receiptScanning: scanning || undefined,
    scansPerMonth: options.scansPerMonth ?? saved?.scansPerMonth,
    receiptStorageMb: options.receiptStorageMb ?? saved?.receiptStorageMb,
  }
}

async function collectAiSettings(
  deps: SetupDeps,
  options: CliOptions,
  savedWorker: SelfhostState | null,
  current: SelfhostState | null,
): Promise<AiSettings> {
  const canAsk = !current?.setupComplete && deps.prompter.interactive && !options.yes
  const savedChoice = savedWorker?.aiConnection
  const on =
    !options.withoutAi &&
    (options.withAi ||
      (savedChoice ??
        (canAsk &&
          (await askYesNo(
            deps.prompter,
            'Let people connect their own AI app, such as Claude, to their expenses? It may need Cloudflare’s paid Workers plan ($5 a month). (y/N) ',
          )))))
  if (!on && savedChoice === undefined) return {}
  return { aiConnection: on, aiNamespaceId: savedWorker?.aiNamespaceId }
}

function requireOrigin(apiUrl: string): void {
  const host = URL.canParse(apiUrl) ? new URL(apiUrl).host : ''
  const expected = `https://${host || 'api.example.com'}`
  if (apiUrl === expected) return
  throw new CliError(
    `AI apps can’t connect to the saved API address ${apiUrl}. It must start with https://, be in lowercase and have nothing after the domain. Run setup again with --api-url and the right address, for example --api-url ${expected}.`,
  )
}

const aiNamespaceTitle = (workerName: string): string => `${workerName}-ai-access`

interface ServiceKey {
  secret: 'RESEND_API_KEY' | 'ANTHROPIC_API_KEY'
  label: string
}

const RESEND: ServiceKey = { secret: 'RESEND_API_KEY', label: 'Resend API key' }
const ANTHROPIC: ServiceKey = { secret: 'ANTHROPIC_API_KEY', label: 'Anthropic API key' }

async function resolveKey(
  deps: SetupDeps,
  workerName: string,
  key: ServiceKey,
  envReplacesStored: boolean,
): Promise<string | undefined> {
  const provided = deps.env[key.secret]
  if (provided && envReplacesStored) return provided
  const stored =
    (await deps.wrangler.workerExists(workerName)) &&
    (await deps.wrangler.listSecrets(workerName)).includes(key.secret)
  if (stored) return undefined
  if (provided) return provided
  return askSecretOrFail(
    deps.prompter,
    `${key.label} (hidden): `,
    `the ${key.label}`,
    `Run setup in your own terminal without --yes so it can ask for the key, or set the ${key.secret} environment variable.`,
  )
}

function describeAccounts(accounts: CloudflareAccount[]): string {
  return accounts.map((account) => `${account.name} (${account.id})`).join(', ')
}

async function chooseAccount(
  prompter: Prompter,
  accounts: CloudflareAccount[],
  wanted: string | undefined,
): Promise<string> {
  if (wanted) {
    if (!accounts.some((account) => account.id === wanted)) {
      throw new CliError(
        `Cloudflare account ${wanted} isn’t available to this login. Available accounts: ${describeAccounts(accounts)}.`,
      )
    }
    return wanted
  }
  if (accounts.length === 0) {
    throw new CliError('This Cloudflare login has no accounts.')
  }
  if (accounts.length === 1) {
    return accounts[0].id
  }
  const list = accounts
    .map((account, i) => `  ${i + 1}. ${account.name} (${account.id})`)
    .join('\n')
  const answer = await askOrFail(
    prompter,
    `Which Cloudflare account?\n${list}\nNumber: `,
    'which Cloudflare account to use',
    `Pass --account-id <id>. Available accounts: ${describeAccounts(accounts)}.`,
  )
  const account = accounts[Number(answer) - 1]
  if (!account) {
    throw new CliError(`"${answer}" isn’t one of the listed accounts.`)
  }
  return account.id
}

async function connectAccount(
  deps: SetupDeps,
  options: CliOptions,
  saved: SelfhostState | null,
): Promise<string> {
  let who = await deps.wrangler.whoami()
  if (!who.loggedIn) {
    if (!deps.prompter.interactive) {
      throw new CliError(
        'You’re not logged in to Cloudflare. Run npx wrangler login, then run setup again.',
      )
    }
    await deps.wrangler.login()
    who = await deps.wrangler.whoami()
    if (!who.loggedIn) {
      throw new CliError(
        'Cloudflare login didn’t finish. Run npx wrangler login, then run setup again.',
      )
    }
  }
  const accountId = await chooseAccount(
    deps.prompter,
    who.accounts,
    options.accountId ?? saved?.accountId,
  )
  deps.wrangler.useAccount(accountId)
  return accountId
}

async function refuseExistingResources(
  wrangler: Wrangler,
  names: ResourceNames,
  saved: SelfhostState | null,
  accountId: string,
  receiptsBucket: string | undefined,
  aiConnection: boolean,
): Promise<void> {
  const known = saved?.accountId === accountId ? saved : null
  const taken: string[] = []
  if (
    known?.pagesProject !== names.pagesProject &&
    (await wrangler.listPagesProjects()).some((p) => p.name === names.pagesProject)
  ) {
    taken.push(`a Pages project "${names.pagesProject}"`)
  }
  if (
    known?.databaseName !== names.databaseName &&
    (await wrangler.listD1()).some((d) => d.name === names.databaseName)
  ) {
    taken.push(`a D1 database "${names.databaseName}"`)
  }
  if (known?.workerName !== names.workerName && (await wrangler.workerExists(names.workerName))) {
    taken.push(`a Worker "${names.workerName}"`)
  }
  if (
    receiptsBucket &&
    (await wrangler.bucketExists(receiptsBucket)) &&
    known?.receiptsBucket !== receiptsBucket
  ) {
    taken.push(`an R2 bucket "${receiptsBucket}"`)
  }
  const knownAi = known?.workerName === names.workerName && known.aiConnection !== undefined
  const namespaceTitle = aiNamespaceTitle(names.workerName)
  if (
    aiConnection &&
    !knownAi &&
    (await wrangler.listKvNamespaces()).some(({ title }) => title === namespaceTitle)
  ) {
    taken.push(`a KV namespace "${namespaceTitle}"`)
  }
  if (taken.length > 0) {
    throw new CliError(
      `This Cloudflare account already has ${taken.join(', ')}. If it’s from an earlier Pancakemaker setup, run setup again with --use-existing. Otherwise pick other names with --pages-project, --database-name, --worker-name and --receipts-bucket.`,
    )
  }
}

async function waitFor<T>(
  deps: SetupDeps,
  find: () => Promise<T | undefined>,
): Promise<T | undefined> {
  for (let attempt = 1; attempt <= LIST_ATTEMPTS; attempt++) {
    const found = await find()
    if (found !== undefined) return found
    if (attempt < LIST_ATTEMPTS) await deps.sleep(LIST_DELAY_MS)
  }
  return undefined
}

async function ensurePagesProject(deps: SetupDeps, name: string): Promise<string> {
  const findDomain = async () =>
    (await deps.wrangler.listPagesProjects())
      .find((project) => project.name === name)
      ?.domains.find((d) => d.endsWith('.pages.dev'))
  let domain = await findDomain()
  if (!domain) {
    if (!(await deps.wrangler.listPagesProjects()).some((project) => project.name === name)) {
      deps.log(`  Creating Pages project ${name}`)
      await deps.wrangler.createPagesProject(name)
    }
    domain = await waitFor(deps, findDomain)
  }
  if (!domain) {
    throw new CliError(
      `Couldn’t find the pages.dev address of Pages project ${name}. Cloudflare can take a moment to list new projects; run setup again in a minute.`,
    )
  }
  return `https://${domain}`
}

async function ensureDatabase(deps: SetupDeps, name: string): Promise<string> {
  const findId = async () => (await deps.wrangler.listD1()).find((db) => db.name === name)?.uuid
  let databaseId = await findId()
  if (!databaseId) {
    deps.log(`  Creating D1 database ${name}`)
    await deps.wrangler.createD1(name)
    databaseId = await waitFor(deps, findId)
  }
  if (!databaseId) {
    throw new CliError(
      `Couldn’t find D1 database ${name} after creating it. Cloudflare can take a moment to list new databases; run setup again in a minute.`,
    )
  }
  return databaseId
}

async function ensureBucket(deps: SetupDeps, name: string): Promise<void> {
  if (await deps.wrangler.bucketExists(name)) return
  deps.log(`  Creating R2 bucket ${name}`)
  await deps.wrangler.createBucket(name)
}

async function ensureAiNamespace(
  deps: SetupDeps,
  title: string,
  savedId: string | undefined,
): Promise<string> {
  const findId = async () => {
    const namespaces = await deps.wrangler.listKvNamespaces()
    const match =
      namespaces.find((namespace) => namespace.id === savedId) ??
      namespaces.find((namespace) => namespace.title === title)
    return match?.id
  }
  let namespaceId = await findId()
  if (!namespaceId) {
    deps.log(`  Creating KV namespace ${title}`)
    await deps.wrangler.createKvNamespace(title)
    namespaceId = await waitFor(deps, findId)
  }
  if (!namespaceId) {
    throw new CliError(
      `Couldn’t find KV namespace ${title} after creating it. Cloudflare can take a moment to list new namespaces; run setup again in a minute.`,
    )
  }
  return namespaceId
}

async function warnIfTurningAiOff(deps: SetupDeps, title: string): Promise<void> {
  const turnBackOn = 'To turn it back on: npm run setup -- --with-ai --use-existing'
  try {
    const namespaces = await deps.wrangler.listKvNamespaces()
    if (!namespaces.some((namespace) => namespace.title === title)) return
    deps.log(
      `  This Worker has had the AI connection before (KV namespace "${title}" exists). It’s off after this run. ${turnBackOn}`,
    )
  } catch {
    deps.log(
      `  Couldn’t check whether the AI connection was on for this Worker. If it was, it’s off after this run. ${turnBackOn}`,
    )
    deps.log('  If you never turned it on, ignore this.')
  }
}

async function writeSettings(deps: SetupDeps, state: ReadySettings): Promise<void> {
  const compatibilityDate = readCompatibilityDate(await deps.files.readWranglerToml())
  await deps.files.writeWorkerConfig(renderWorkerConfig(state, compatibilityDate))
  await deps.files.saveState(state)
}

function customAddress(address: string | undefined, cloudflareDomain: string): string | undefined {
  return address?.endsWith(cloudflareDomain) ? undefined : address
}

async function deployWorker(
  deps: SetupDeps,
  state: SelfhostState,
  chosenUrl: string | undefined,
): Promise<string> {
  const deployedUrl = await deps.wrangler.deployWorker()
  const apiUrl = chosenUrl ?? deployedUrl ?? state.apiUrl
  if (!apiUrl) {
    throw new CliError(
      'Deployed, but couldn’t find the workers.dev address in wrangler’s output. Run setup again with --api-url and the Worker address shown above.',
    )
  }
  await deps.files.saveState({ ...state, apiUrl })
  return apiUrl
}

async function deployWithApiUrl(
  deps: SetupDeps,
  state: ReadySettings,
  chosenUrl: string | undefined,
): Promise<string> {
  const apiUrl = await deployWorker(deps, state, chosenUrl)
  if (state.aiConnection && apiUrl !== state.apiUrl) {
    deps.log(`  Deploying again, so AI apps are told the API’s address: ${apiUrl}`)
    await writeSettings(deps, { ...state, apiUrl })
    await deps.wrangler.deployWorker()
  }
  return apiUrl
}

async function ensureSecrets(
  deps: SetupDeps,
  workerName: string,
  keys: Partial<Record<ServiceKey['secret'], string>>,
): Promise<void> {
  const existing = await deps.wrangler.listSecrets(workerName)
  if (!existing.includes('JWT_SECRET')) {
    deps.log('  Creating the sign-in secret')
    await deps.wrangler.putSecret(workerName, 'JWT_SECRET', deps.generateSecret())
  }
  for (const [name, value] of Object.entries(keys)) {
    if (!value) continue
    await deps.wrangler.putSecret(workerName, name, value)
    if (name === ANTHROPIC.secret && existing.includes(name)) {
      deps.log(`  Replaced the stored ${ANTHROPIC.label}`)
    }
  }
}

async function waitForOk(deps: SetupDeps, url: string): Promise<boolean> {
  for (let attempt = 1; attempt <= HEALTH_ATTEMPTS; attempt++) {
    const ok = await deps.fetch(url).then(
      (res) => res.ok,
      () => false,
    )
    if (ok) return true
    if (attempt < HEALTH_ATTEMPTS) await deps.sleep(HEALTH_DELAY_MS)
  }
  return false
}

async function checkHealth(deps: SetupDeps, apiUrl: string, appUrl: string): Promise<string[]> {
  deps.log('→ Health check')
  const warnings: string[] = []
  const targets: [string, string][] = [
    ['The API', `${apiUrl}/health`],
    ['The app', appUrl],
  ]
  for (const [label, url] of targets) {
    if (!(await waitForOk(deps, url))) {
      warnings.push(
        `${label} at ${url} isn’t answering yet. New addresses can take a few minutes. Run npm run doctor in a few minutes to check.`,
      )
    }
  }
  return warnings
}

async function runStep<T>(deps: SetupDeps, name: string, action: () => Promise<T>): Promise<T> {
  deps.log(`→ ${name}`)
  try {
    return await action()
  } catch (error) {
    if (error instanceof StepError) throw error
    throw new StepError(name, error)
  }
}

function withoutQuestions(prompter: Prompter): Prompter {
  return {
    interactive: false,
    ask: (question) => prompter.ask(question),
    askSecret: (question) => prompter.askSecret(question),
    close: () => prompter.close(),
  }
}

export async function runSetup(baseDeps: SetupDeps, options: CliOptions): Promise<SetupResult> {
  const deps = options.yes
    ? { ...baseDeps, prompter: withoutQuestions(baseDeps.prompter) }
    : baseDeps
  requireNodeVersion(deps.nodeVersion)
  const saved = await deps.files.loadState()
  const names = resolveNames(saved, options)
  const current = sameInstall(saved, names, options)
  const answers = await collectAnswers(deps, options, saved, current)

  const receipts = await collectReceiptSettings(deps, options, saved, current)
  const { receiptsBucket } = receipts
  const aiChoice = await collectAiSettings(
    deps,
    options,
    saved?.workerName === names.workerName ? saved : null,
    current,
  )

  const accountId = await runStep(deps, 'Cloudflare login', () =>
    connectAccount(deps, options, saved),
  )
  const sameAccount = saved?.accountId === accountId ? saved : null
  const sameProject = sameAccount?.pagesProject === names.pagesProject ? sameAccount : null
  const sameWorker = sameAccount?.workerName === names.workerName ? sameAccount : null
  const knownApiUrl = options.apiUrl ?? sameWorker?.apiUrl
  // Another account has neither the namespace nor the ledger that being off would keep.
  const freshAi: AiSettings = aiChoice.aiConnection ? { aiConnection: true } : {}
  const ai = sameWorker ? aiChoice : freshAi
  if (ai.aiConnection && knownApiUrl) requireOrigin(knownApiUrl)
  const resendKey = answers.emailEnabled
    ? await runStep(deps, 'Email settings', () => resolveKey(deps, names.workerName, RESEND, true))
    : undefined
  const anthropicKey = receipts.receiptScanning
    ? await runStep(deps, 'Receipt scanning', () =>
        resolveKey(deps, names.workerName, ANTHROPIC, options.withScanning === true),
      )
    : undefined
  if (!options.useExisting) {
    await runStep(deps, 'Name check', () =>
      refuseExistingResources(
        deps.wrangler,
        names,
        saved,
        accountId,
        receiptsBucket,
        ai.aiConnection === true,
      ),
    )
  } else {
    // These fail here, before anything is created, when R2 is off or KV can't be reached.
    if (receiptsBucket) {
      await runStep(deps, 'Receipt storage check', () => deps.wrangler.bucketExists(receiptsBucket))
    }
    if (ai.aiConnection) {
      await runStep(deps, 'AI connection storage check', () => deps.wrangler.listKvNamespaces())
    } else if (ai.aiConnection === undefined && !options.withoutAi) {
      await warnIfTurningAiOff(deps, aiNamespaceTitle(names.workerName))
    }
  }
  // Saved before anything is created, so a run that fails partway recognizes its own resources.
  await deps.files.saveState(
    current
      ? { ...current, apiUrl: knownApiUrl, ...receipts, ...ai }
      : {
          version: 1,
          accountId,
          ...names,
          apiUrl: knownApiUrl,
          emailEnabled: answers.emailEnabled,
          emailFrom: answers.emailFrom,
          ...receipts,
          ...ai,
        },
  )
  const pagesUrl = await runStep(deps, 'Frontend project', () =>
    ensurePagesProject(deps, names.pagesProject),
  )
  const databaseId = await runStep(deps, 'Database', () => ensureDatabase(deps, names.databaseName))
  if (receiptsBucket) {
    await runStep(deps, 'Receipt storage', () => ensureBucket(deps, receiptsBucket))
  }
  const aiNamespaceId = ai.aiConnection
    ? await runStep(deps, 'AI connection storage', () =>
        ensureAiNamespace(deps, aiNamespaceTitle(names.workerName), ai.aiNamespaceId),
      )
    : ai.aiNamespaceId

  const appUrl = options.appUrl ?? customAddress(sameProject?.appUrl, '.pages.dev') ?? pagesUrl
  const state: ReadySettings = {
    version: 1,
    accountId,
    ...names,
    databaseId,
    appUrl,
    apiUrl: knownApiUrl,
    emailEnabled: answers.emailEnabled,
    emailFrom: answers.emailFrom,
    ...receipts,
    ...ai,
    aiNamespaceId,
    setupComplete: current?.setupComplete,
  }

  await runStep(deps, 'Settings', () => writeSettings(deps, state))
  await runStep(deps, 'Database migrations', () =>
    deps.wrangler.applyMigrations(names.databaseName),
  )
  const apiUrl = await runStep(deps, 'Worker deploy', () =>
    deployWithApiUrl(
      deps,
      state,
      options.apiUrl ?? customAddress(sameWorker?.apiUrl, '.workers.dev'),
    ),
  )
  await runStep(deps, 'Secrets', () =>
    ensureSecrets(deps, names.workerName, {
      RESEND_API_KEY: resendKey,
      ANTHROPIC_API_KEY: anthropicKey,
    }),
  )
  await runStep(deps, 'Frontend deploy', async () => {
    await deps.buildWeb(apiUrl)
    await deps.wrangler.deployPages(names.pagesProject, deps.webDist)
  })

  const warnings = await checkHealth(deps, apiUrl, appUrl)
  const signInEmail = answers.signInEmail
  const signInLink =
    signInEmail === null
      ? null
      : await runStep(deps, 'Sign-in link', () =>
          createSignInLink(
            { wrangler: deps.wrangler, now: deps.now },
            { databaseName: names.databaseName, appUrl, email: signInEmail },
          ),
        )

  await deps.files.saveState({ ...state, apiUrl, setupComplete: true })
  return {
    appUrl,
    apiUrl,
    signInLink,
    aiConnection: ai.aiConnection === true,
    // Without the flag, a saved "off" is from an earlier run.
    aiTurnedOff: options.withoutAi === true && ai.aiConnection === false,
    warnings,
  }
}
