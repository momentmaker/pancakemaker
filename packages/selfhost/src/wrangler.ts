import { createRequire } from 'node:module'
import { join } from 'node:path'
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

export function parseWorkersDevUrl(stdout: string): string | null {
  return stdout.match(/https:\/\/[a-z0-9.-]+\.workers\.dev/i)?.[0] ?? null
}

export function reportsPendingMigrations(stdout: string): boolean {
  return !stdout.includes('No migrations to apply')
}

export function resolveWranglerBin(workerDir: string): string {
  try {
    return createRequire(join(workerDir, 'package.json')).resolve('wrangler/bin/wrangler.js')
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
      env: accountId ? { CLOUDFLARE_ACCOUNT_ID: accountId } : {},
      ...extras,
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
      return result.code === 0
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
      return parseWorkersDevUrl(await wrangler(['deploy'], 'worker', { interactive: true }))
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
