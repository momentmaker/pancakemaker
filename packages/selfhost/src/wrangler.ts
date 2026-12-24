import { randomUUID } from 'node:crypto'
import { readFile, rm } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { CliError } from './errors.js'
import type { RepoPaths } from './paths.js'
import type { CommandRunner, RunResult } from './process.js'

export interface CloudflareAccount {
  id: string
  name: string
}

export interface WhoamiResult {
  loggedIn: boolean
  accounts: CloudflareAccount[]
}

export interface D1DatabaseInfo {
  uuid: string
  name: string
}

export interface KvNamespace {
  id: string
  title: string
}

export interface PagesProject {
  name: string
  domains: string[]
}

export interface Wrangler {
  useAccount(accountId: string): void
  whoami(): Promise<WhoamiResult>
  login(): Promise<void>
  listD1(): Promise<D1DatabaseInfo[]>
  createD1(name: string): Promise<void>
  bucketExists(name: string): Promise<boolean>
  createBucket(name: string): Promise<void>
  listKvNamespaces(): Promise<KvNamespace[]>
  createKvNamespace(title: string): Promise<void>
  listPagesProjects(): Promise<PagesProject[]>
  createPagesProject(name: string): Promise<void>
  workerExists(workerName: string): Promise<boolean>
  applyMigrations(databaseName: string): Promise<void>
  hasPendingMigrations(databaseName: string): Promise<boolean>
  deployWorker(): Promise<string | null>
  listSecrets(workerName: string): Promise<string[]>
  putSecret(workerName: string, name: string, value: string): Promise<void>
  deployPages(projectName: string, directory: string): Promise<void>
  executeSql(databaseName: string, sql: string): Promise<void>
}

export interface CreateWranglerOptions {
  run: CommandRunner
  nodePath: string
  wranglerBin: string
  paths: RepoPaths
}

type Scope = 'worker' | 'account'

interface ExecExtras {
  input?: string
  interactive?: boolean
  env?: Record<string, string>
}

const ERROR_TAIL_LINES = 15

function tail(text: string): string {
  return text.trim().split('\n').slice(-ERROR_TAIL_LINES).join('\n')
}

function parseJson(stdout: string, what: string): unknown {
  const start = stdout.search(/[[{]/)
  try {
    if (start === -1) throw new Error('no JSON in the output')
    return JSON.parse(stdout.slice(start))
  } catch (error) {
    throw new CliError(
      `Could not read ${what} from wrangler’s output (${error instanceof Error ? error.message : String(error)}).`,
    )
  }
}

export function parseWhoami(stdout: string): WhoamiResult {
  const raw = parseJson(stdout, 'your Cloudflare login') as {
    loggedIn?: boolean
    accounts?: { id: string; name: string }[]
  }
  return {
    loggedIn: raw.loggedIn === true,
    accounts: (raw.accounts ?? []).map(({ id, name }) => ({ id, name })),
  }
}

export function parseD1List(stdout: string): D1DatabaseInfo[] {
  const raw = parseJson(stdout, 'D1 databases') as { uuid: string; name: string }[]
  return raw.map(({ uuid, name }) => ({ uuid, name }))
}

export function parseKvNamespaces(stdout: string): KvNamespace[] {
  const raw = parseJson(stdout, 'KV namespaces') as { id: string; title: string }[]
  return raw.map(({ id, title }) => ({ id, title }))
}

export function parsePagesProjects(stdout: string): PagesProject[] {
  const raw = parseJson(stdout, 'Pages projects') as Record<string, string>[]
  return raw.map((project) => ({
    name: project['Project Name'],
    domains: (project['Project Domains'] ?? '')
      .split(',')
      .map((domain) => domain.trim())
      .filter(Boolean),
  }))
}

export function parseSecretNames(stdout: string): string[] {
  return (parseJson(stdout, 'Worker secrets') as { name: string }[]).map((secret) => secret.name)
}

export function parseDeployRecord(record: string): string | null {
  for (const line of record.split('\n')) {
    if (!line.trim()) continue
    const entry = JSON.parse(line) as { type?: string; targets?: unknown }
    if (entry.type !== 'deploy' || !Array.isArray(entry.targets)) continue
    const target = entry.targets.find(
      (value): value is string => typeof value === 'string' && /\.workers\.dev$/.test(value),
    )
    if (target) return target.startsWith('https://') ? target : `https://${target}`
  }
  return null
}

async function readIfPresent(path: string): Promise<string> {
  try {
    return await readFile(path, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return ''
    throw error
  }
}

export function reportsPendingMigrations(stdout: string): boolean {
  return !stdout.includes('No migrations to apply')
}

export function resolveWranglerBin(folder: string): string {
  try {
    const { resolve } = createRequire(join(folder, 'package.json'))
    return join(dirname(resolve('wrangler/package.json')), 'bin', 'wrangler.js')
  } catch {
    throw new CliError('Couldn’t find wrangler. Run npm install first.')
  }
}

export function createWrangler(options: CreateWranglerOptions): Wrangler {
  let accountId: string | undefined

  function exec(args: string[], scope: Scope, extras: ExecExtras = {}): Promise<RunResult> {
    const inWorker = scope === 'worker'
    const configArgs = inWorker ? ['--config', options.paths.workerConfigFile] : []
    return options.run(options.nodePath, [options.wranglerBin, ...args, ...configArgs], {
      cwd: inWorker ? options.paths.workerDir : options.paths.webDir,
      env: { ...(accountId ? { CLOUDFLARE_ACCOUNT_ID: accountId } : {}), ...extras.env },
      input: extras.input,
      interactive: extras.interactive,
    })
  }

  async function wrangler(args: string[], scope: Scope, extras: ExecExtras = {}): Promise<string> {
    const result = await exec(args, scope, extras)
    if (result.code !== 0) {
      throw new CliError(
        `wrangler ${args.slice(0, 3).join(' ')} failed.`,
        tail(result.stderr || result.stdout),
      )
    }
    return result.stdout
  }

  return {
    useAccount(id) {
      accountId = id
    },
    async whoami() {
      const result = await exec(['whoami', '--json'], 'account')
      return result.code === 0 ? parseWhoami(result.stdout) : { loggedIn: false, accounts: [] }
    },
    async login() {
      await wrangler(['login'], 'account', { interactive: true })
    },
    async listD1() {
      return parseD1List(await wrangler(['d1', 'list', '--json'], 'account'))
    },
    async createD1(name) {
      await wrangler(['d1', 'create', name], 'account')
    },
    async bucketExists(name) {
      const result = await exec(['r2', 'bucket', 'info', name, '--json'], 'account')
      if (result.code === 0) return true
      const output = `${result.stderr}\n${result.stdout}`
      if (/\[code: 10042\]|enable R2/i.test(output)) {
        throw new CliError(
          'R2 isn’t turned on for this Cloudflare account.',
          'Open R2 in the Cloudflare dashboard (https://dash.cloudflare.com/?to=/:account/r2) and turn it on. It has a free allowance, but Cloudflare may ask for a payment method. Then run setup again.',
        )
      }
      if (/\[code: 10006\]|bucket does not exist/i.test(output)) return false
      throw new CliError(`Couldn’t check whether R2 bucket ${name} exists.`, tail(output))
    },
    async createBucket(name) {
      await wrangler(['r2', 'bucket', 'create', name], 'account')
    },
    async listKvNamespaces() {
      return parseKvNamespaces(await wrangler(['kv', 'namespace', 'list'], 'account'))
    },
    async createKvNamespace(title) {
      await wrangler(['kv', 'namespace', 'create', title], 'account')
    },
    async listPagesProjects() {
      return parsePagesProjects(await wrangler(['pages', 'project', 'list', '--json'], 'account'))
    },
    async createPagesProject(name) {
      await wrangler(['pages', 'project', 'create', name, '--production-branch', 'main'], 'account')
    },
    async workerExists(workerName) {
      const result = await exec(
        ['secret', 'list', '--name', workerName, '--format', 'json'],
        'account',
      )
      if (result.code === 0) return true
      const output = `${result.stderr}\n${result.stdout}`
      if (/not found/i.test(output)) return false
      throw new CliError(`Couldn’t check whether Worker ${workerName} exists.`, tail(output))
    },
    async applyMigrations(databaseName) {
      await wrangler(['d1', 'migrations', 'apply', databaseName, '--remote'], 'worker')
    },
    async hasPendingMigrations(databaseName) {
      return reportsPendingMigrations(
        await wrangler(['d1', 'migrations', 'list', databaseName, '--remote'], 'worker'),
      )
    },
    async deployWorker() {
      const recordPath = join(tmpdir(), `pancakemaker-deploy-${randomUUID()}.jsonl`)
      try {
        const result = await exec(['deploy'], 'worker', {
          interactive: true,
          env: { WRANGLER_OUTPUT_FILE_PATH: recordPath },
        })
        if (result.code !== 0) {
          const onboarding = accountId
            ? `https://dash.cloudflare.com/${accountId}/workers/onboarding`
            : 'https://dash.cloudflare.com/?to=/:account/workers/onboarding'
          throw new CliError(
            `wrangler deploy failed. See the output above. If it mentions a workers.dev subdomain, pick one at ${onboarding}, then run setup again.`,
          )
        }
        return parseDeployRecord(await readIfPresent(recordPath))
      } finally {
        await rm(recordPath, { force: true })
      }
    },
    async listSecrets(workerName) {
      return parseSecretNames(
        await wrangler(['secret', 'list', '--name', workerName, '--format', 'json'], 'account'),
      )
    },
    async putSecret(workerName, name, value) {
      await wrangler(['secret', 'put', name, '--name', workerName], 'account', { input: value })
    },
    async deployPages(projectName, directory) {
      await wrangler(
        [
          'pages',
          'deploy',
          directory,
          '--project-name',
          projectName,
          '--branch',
          'main',
          '--commit-dirty=true',
        ],
        'account',
      )
    },
    async executeSql(databaseName, sql) {
      await wrangler(
        ['d1', 'execute', databaseName, '--remote', '--yes', '--json', '--command', sql],
        'worker',
      )
    },
  }
}
