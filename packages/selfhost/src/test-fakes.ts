import type {
  CloudflareAccount,
  D1DatabaseInfo,
  PagesProject,
  WhoamiResult,
  Wrangler,
} from './wrangler.js'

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
