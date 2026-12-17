import { isValidEmail } from '@pancakemaker/shared'
import type { CliOptions } from './args.js'
import { readCompatibilityDate, renderWorkerConfig } from './config.js'
import { CliError, MissingInputError } from './errors.js'
import type { Prompter } from './prompts.js'
import { createSignInLink, type SignInLink } from './sign-in.js'
import { resolveNames, type ResourceNames, type SelfhostState } from './state.js'
import type { CloudflareAccount, Wrangler } from './wrangler.js'

const REQUIRED_NODE_MAJOR = 22
const HEALTH_ATTEMPTS = 12
const HEALTH_DELAY_MS = 5_000
const LIST_ATTEMPTS = 12
const LIST_DELAY_MS = 5_000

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
  const major = Number(version.replace(/^v/, '').split('.')[0])
  if (!(major >= REQUIRED_NODE_MAJOR)) {
    throw new CliError(
      `Pancakemaker needs Node ${REQUIRED_NODE_MAJOR} or later, and this is Node ${version}. Install Node ${REQUIRED_NODE_MAJOR}, then run setup again.`,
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

async function askToEnableEmail(prompter: Prompter): Promise<boolean> {
  const answer = await prompter.ask(
    'Turn on email sign-in? It needs your own domain and a Resend account. Most people skip it. (y/N) ',
  )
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
        (await askToEnableEmail(deps.prompter))))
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

async function resolveResendKey(deps: SetupDeps, workerName: string): Promise<string | undefined> {
  if (deps.env.RESEND_API_KEY) return deps.env.RESEND_API_KEY
  const stored =
    (await deps.wrangler.workerExists(workerName)) &&
    (await deps.wrangler.listSecrets(workerName)).includes('RESEND_API_KEY')
  if (stored) return undefined
  return askSecretOrFail(
    deps.prompter,
    'Resend API key (hidden): ',
    'the Resend API key',
    'Run setup in your own terminal without --yes so it can ask for the key, or set the RESEND_API_KEY environment variable.',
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
): Promise<void> {
  const known = saved?.accountId === accountId ? saved : null
  const taken: string[] = []
  if (
    known?.pagesProject !== names.pagesProject &&
    (await wrangler.listPagesProjects()).some((p) => p.name === names.pagesProject)
  ) {
    taken.push(`Pages project "${names.pagesProject}"`)
  }
  if (
    known?.databaseName !== names.databaseName &&
    (await wrangler.listD1()).some((d) => d.name === names.databaseName)
  ) {
    taken.push(`D1 database "${names.databaseName}"`)
  }
  if (known?.workerName !== names.workerName && (await wrangler.workerExists(names.workerName))) {
    taken.push(`Worker "${names.workerName}"`)
  }
  if (taken.length > 0) {
    throw new CliError(
      `This Cloudflare account already has a ${taken.join(', ')}. If it’s from an earlier Pancakemaker setup, run setup again with --use-existing. Otherwise pick other names with --pages-project, --database-name and --worker-name.`,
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

async function writeSettings(deps: SetupDeps, state: ReadySettings): Promise<void> {
  const compatibilityDate = readCompatibilityDate(await deps.files.readWranglerToml())
  await deps.files.writeWorkerConfig(renderWorkerConfig(state, compatibilityDate))
  await deps.files.saveState(state)
}

async function deployWorker(deps: SetupDeps, state: SelfhostState): Promise<string> {
  const deployedUrl = await deps.wrangler.deployWorker()
  const apiUrl = state.apiUrl ?? deployedUrl
  if (!apiUrl) {
    throw new CliError(
      'Deployed, but couldn’t find the workers.dev address in wrangler’s output. Run setup again with --api-url and the Worker address shown above.',
    )
  }
  await deps.files.saveState({ ...state, apiUrl })
  return apiUrl
}

async function ensureSecrets(
  deps: SetupDeps,
  workerName: string,
  resendKey: string | undefined,
): Promise<void> {
  const existing = await deps.wrangler.listSecrets(workerName)
  if (!existing.includes('JWT_SECRET')) {
    deps.log('  Creating the sign-in secret')
    await deps.wrangler.putSecret(workerName, 'JWT_SECRET', deps.generateSecret())
  }
  if (resendKey) {
    await deps.wrangler.putSecret(workerName, 'RESEND_API_KEY', resendKey)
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

  const accountId = await runStep(deps, 'Cloudflare login', () =>
    connectAccount(deps, options, saved),
  )
  const resendKey = answers.emailEnabled
    ? await runStep(deps, 'Email settings', () => resolveResendKey(deps, names.workerName))
    : undefined
  if (!options.useExisting) {
    await runStep(deps, 'Name check', () =>
      refuseExistingResources(deps.wrangler, names, saved, accountId),
    )
  }
  if (!current) {
    await deps.files.saveState({
      version: 1,
      accountId,
      ...names,
      emailEnabled: answers.emailEnabled,
      emailFrom: answers.emailFrom,
    })
  }
  const pagesUrl = await runStep(deps, 'Frontend project', () =>
    ensurePagesProject(deps, names.pagesProject),
  )
  const databaseId = await runStep(deps, 'Database', () => ensureDatabase(deps, names.databaseName))

  const sameProject = saved?.pagesProject === names.pagesProject ? saved : null
  const sameWorker = saved?.workerName === names.workerName ? saved : null
  const appUrl = options.appUrl ?? sameProject?.appUrl ?? pagesUrl
  const state: ReadySettings = {
    version: 1,
    accountId,
    ...names,
    databaseId,
    appUrl,
    apiUrl: options.apiUrl ?? sameWorker?.apiUrl,
    emailEnabled: answers.emailEnabled,
    emailFrom: answers.emailFrom,
    setupComplete: current?.setupComplete,
  }

  await runStep(deps, 'Settings', () => writeSettings(deps, state))
  await runStep(deps, 'Database migrations', () =>
    deps.wrangler.applyMigrations(names.databaseName),
  )
  const apiUrl = await runStep(deps, 'Worker deploy', () => deployWorker(deps, state))
  await runStep(deps, 'Secrets', () => ensureSecrets(deps, names.workerName, resendKey))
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
  return { appUrl, apiUrl, signInLink, warnings }
}
