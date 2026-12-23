import { CliError } from './errors.js'
import type {
  CloudflareAccount,
  D1DatabaseInfo,
  KvNamespace,
  PagesProject,
  WhoamiResult,
  Wrangler,
} from './wrangler.js'
import type { SetupFiles } from './setup.js'
import type { SelfhostState } from './state.js'

export class FakeWrangler implements Wrangler {
  loggedIn = true
  accounts: CloudflareAccount[] = [{ id: 'acc-1', name: 'Personal' }]
  projects: PagesProject[] = []
  databases: D1DatabaseInfo[] = []
  workers = new Set<string>()
  secrets = new Map<string, Set<string>>()
  pendingMigrations = false
  workersDevUrl: string | null = 'https://pancakemaker-api.me.workers.dev'
  executedSql: string[] = []
  calls: string[] = []
  r2Enabled = true
  buckets = new Set<string>()
  namespaces: KvNamespace[] = []

  async listKvNamespaces(): Promise<KvNamespace[]> {
    return this.namespaces
  }

  async createKvNamespace(title: string): Promise<void> {
    this.calls.push(`createKvNamespace ${title}`)
    this.namespaces.push({ id: `kv-${this.namespaces.length + 1}`, title })
  }

  async bucketExists(name: string): Promise<boolean> {
    if (!this.r2Enabled) throw new CliError('R2 isn’t turned on for this Cloudflare account.')
    return this.buckets.has(name)
  }

  async createBucket(name: string): Promise<void> {
    this.calls.push(`createBucket ${name}`)
    this.buckets.add(name)
  }

  useAccount(accountId: string): void {
    this.calls.push(`useAccount ${accountId}`)
  }

  async whoami(): Promise<WhoamiResult> {
    return { loggedIn: this.loggedIn, accounts: this.accounts }
  }

  async login(): Promise<void> {
    this.calls.push('login')
    this.loggedIn = true
  }

  async listD1(): Promise<D1DatabaseInfo[]> {
    return this.databases
  }

  async createD1(name: string): Promise<void> {
    this.calls.push(`createD1 ${name}`)
    this.databases.push({ name, uuid: `uuid-${name}` })
  }

  async listPagesProjects(): Promise<PagesProject[]> {
    return this.projects
  }

  async createPagesProject(name: string): Promise<void> {
    this.calls.push(`createPagesProject ${name}`)
    this.projects.push({ name, domains: [`${name}-abc.pages.dev`] })
  }

  async workerExists(workerName: string): Promise<boolean> {
    return this.workers.has(workerName)
  }

  async applyMigrations(databaseName: string): Promise<void> {
    this.calls.push(`applyMigrations ${databaseName}`)
    this.pendingMigrations = false
  }

  async hasPendingMigrations(): Promise<boolean> {
    return this.pendingMigrations
  }

  async deployWorker(): Promise<string | null> {
    this.calls.push('deployWorker')
    return this.workersDevUrl
  }

  async listSecrets(workerName: string): Promise<string[]> {
    return [...(this.secrets.get(workerName) ?? [])]
  }

  async putSecret(workerName: string, name: string): Promise<void> {
    this.calls.push(`putSecret ${name}`)
    const names = this.secrets.get(workerName) ?? new Set<string>()
    names.add(name)
    this.secrets.set(workerName, names)
  }

  async deployPages(projectName: string): Promise<void> {
    this.calls.push(`deployPages ${projectName}`)
  }

  async executeSql(databaseName: string, sql: string): Promise<void> {
    this.calls.push(`executeSql ${databaseName}`)
    this.executedSql.push(sql)
  }
}

export function createMemoryFiles() {
  const files: { state: SelfhostState | null; workerConfig: string } = {
    state: null,
    workerConfig: '',
  }
  const api: SetupFiles = {
    loadState: async () => files.state,
    saveState: async (state) => {
      files.state = state
    },
    readWranglerToml: async () =>
      'name = "pancakemaker-api"\nmain = "src/worker.ts"\ncompatibility_date = "2025-02-01"\n',
    writeWorkerConfig: async (content) => {
      files.workerConfig = content
    },
  }
  return { files, api }
}

export function createFakeFetch(
  handler: (url: string, init?: RequestInit) => Response | Promise<Response>,
): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) =>
    handler(input instanceof Request ? input.url : String(input), init)) as typeof fetch
}
