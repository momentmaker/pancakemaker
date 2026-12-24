import { describe, it, expect } from 'vitest'
import { PassThrough } from 'node:stream'
import { parseCliArgs, type CliOptions } from './args.js'
import { runDoctor } from './doctor.js'
import { CliError } from './errors.js'
import { createPrompter } from './prompts.js'
import { runSetup, type SetupDeps, type SetupFiles } from './setup.js'
import { FakeWrangler, createFakeFetch, createMemoryFiles } from './test-fakes.js'

const OPTIONS: CliOptions = { yes: true, withEmail: false, useExisting: false }
const FIRST_RUN: CliOptions = { ...OPTIONS, email: 'you@example.com' }

function makeDeps(
  wrangler: FakeWrangler,
  files: SetupFiles = createMemoryFiles().api,
  overrides: Partial<SetupDeps> = {},
): SetupDeps {
  return {
    wrangler,
    files,
    prompter: createPrompter(new PassThrough(), new PassThrough()),
    buildWeb: async () => {},
    fetch: createFakeFetch(() => new Response('ok')),
    log: () => {},
    now: () => new Date('2026-12-16T12:00:00.000Z'),
    sleep: async () => {},
    env: {},
    nodeVersion: 'v22.12.0',
    webDist: '/repo/apps/web/dist',
    generateSecret: () => 'generated-secret',
    ...overrides,
  }
}

describe('runSetup', () => {
  it('creates and deploys everything on a first install', async () => {
    // #given
    const wrangler = new FakeWrangler()

    // #when
    await runSetup(makeDeps(wrangler), FIRST_RUN)

    // #then
    expect(wrangler.calls).toEqual([
      'useAccount acc-1',
      'createPagesProject pancakemaker',
      'createD1 pancakemaker',
      'applyMigrations pancakemaker',
      'deployWorker',
      'putSecret JWT_SECRET',
      'deployPages pancakemaker',
      'executeSql pancakemaker',
    ])
  })

  it('changes only what it must on a second run', async () => {
    // #given
    const wrangler = new FakeWrangler()
    const memory = createMemoryFiles()
    await runSetup(makeDeps(wrangler, memory.api), FIRST_RUN)
    wrangler.calls = []

    // #when
    await runSetup(makeDeps(wrangler, memory.api), OPTIONS)

    // #then
    expect(wrangler.calls).toEqual([
      'useAccount acc-1',
      'applyMigrations pancakemaker',
      'deployWorker',
      'deployPages pancakemaker',
    ])
  })

  it('returns a sign-in link on the new app address', async () => {
    // #when
    const result = await runSetup(makeDeps(new FakeWrangler()), FIRST_RUN)

    // #then
    expect(
      result.signInLink?.url.startsWith('https://pancakemaker-abc.pages.dev/auth/verify?token='),
    ).toBe(true)
  })

  it('needs the sign-in email on a first install without a terminal', async () => {
    await expect(runSetup(makeDeps(new FakeWrangler()), OPTIONS)).rejects.toThrow('--email')
  })

  it('creates nothing when a required answer is missing', async () => {
    // #given
    const wrangler = new FakeWrangler()

    // #when
    await runSetup(makeDeps(wrangler), OPTIONS).catch(() => undefined)

    // #then
    expect(wrangler.calls).toEqual([])
  })

  it('needs an account choice when the login has several accounts', async () => {
    // #given
    const wrangler = new FakeWrangler()
    wrangler.accounts = [
      { id: 'acc-1', name: 'Personal' },
      { id: 'acc-2', name: 'Work' },
    ]

    // #then
    await expect(runSetup(makeDeps(wrangler), FIRST_RUN)).rejects.toThrow('--account-id')
  })

  it('asks for a Cloudflare login without a terminal', async () => {
    // #given
    const wrangler = new FakeWrangler()
    wrangler.loggedIn = false

    // #then
    await expect(runSetup(makeDeps(wrangler), FIRST_RUN)).rejects.toThrow('npx wrangler login')
  })

  it('stops a first install when a database with the same name exists', async () => {
    // #given
    const wrangler = new FakeWrangler()
    wrangler.databases.push({ name: 'pancakemaker', uuid: 'prod-db' })

    // #then
    await expect(runSetup(makeDeps(wrangler), FIRST_RUN)).rejects.toThrow('--use-existing')
  })

  it('stops a first install when a Worker with the same name exists', async () => {
    // #given
    const wrangler = new FakeWrangler()
    wrangler.workers.add('pancakemaker-api')

    // #then
    await expect(runSetup(makeDeps(wrangler), FIRST_RUN)).rejects.toThrow('--use-existing')
  })

  it('adopts same-named resources with --use-existing', async () => {
    // #given
    const wrangler = new FakeWrangler()
    wrangler.databases.push({ name: 'pancakemaker', uuid: 'earlier-db' })

    // #when
    await runSetup(makeDeps(wrangler), { ...FIRST_RUN, useExisting: true })

    // #then
    expect(wrangler.calls).not.toContain('createD1 pancakemaker')
  })

  it('uses --app-url in the Worker config', async () => {
    // #given
    const memory = createMemoryFiles()

    // #when
    await runSetup(makeDeps(new FakeWrangler(), memory.api), {
      ...FIRST_RUN,
      appUrl: 'https://money.example.com',
    })

    // #then
    expect(memory.files.workerConfig).toContain('"APP_URL": "https://money.example.com"')
  })

  describe('addresses on a later run', () => {
    const NEW_APP = 'https://pancakemaker-new.pages.dev'
    const NEW_API = 'https://pancakemaker-api.new.workers.dev'

    async function installed(options: Partial<CliOptions> = {}) {
      const wrangler = new FakeWrangler()
      const memory = createMemoryFiles()
      const builtFor: string[] = []
      const deps = (on: FakeWrangler) =>
        makeDeps(on, memory.api, { buildWeb: async (apiUrl) => void builtFor.push(apiUrl) })
      await runSetup(deps(wrangler), { ...FIRST_RUN, ...options })
      return { wrangler, memory, builtFor, deps }
    }

    function otherAccount(): FakeWrangler {
      const wrangler = new FakeWrangler()
      wrangler.accounts = [{ id: 'acc-2', name: 'Family' }]
      wrangler.workersDevUrl = NEW_API
      wrangler.createPagesProject = async (name) => {
        wrangler.projects.push({ name, domains: ['pancakemaker-new.pages.dev'] })
      }
      return wrangler
    }

    it('come from the new account after moving to one', async () => {
      // #given
      const { memory, builtFor, deps } = await installed()

      // #when
      const result = await runSetup(deps(otherAccount()), { ...FIRST_RUN, accountId: 'acc-2' })

      // #then
      expect(result).toMatchObject({ appUrl: NEW_APP, apiUrl: NEW_API })
      expect(builtFor.at(-1)).toBe(NEW_API)
      expect(memory.files.workerConfig).toContain(`"APP_URL": "${NEW_APP}"`)
    })

    it('leave a custom domain behind after moving to another account', async () => {
      // #given
      const { deps } = await installed({
        appUrl: 'https://money.example.com',
        apiUrl: 'https://api.money.example.com',
      })

      // #when
      const result = await runSetup(deps(otherAccount()), { ...FIRST_RUN, accountId: 'acc-2' })

      // #then
      expect(result).toMatchObject({ appUrl: NEW_APP, apiUrl: NEW_API })
    })

    it('follow a changed workers.dev or pages.dev address', async () => {
      // #given
      const { wrangler, deps } = await installed()
      wrangler.workersDevUrl = NEW_API
      wrangler.projects = [{ name: 'pancakemaker', domains: ['pancakemaker-new.pages.dev'] }]

      // #when
      const result = await runSetup(deps(wrangler), OPTIONS)

      // #then
      expect(result).toMatchObject({ appUrl: NEW_APP, apiUrl: NEW_API })
    })

    it('keep the saved API address when the deploy doesn’t report one', async () => {
      // #given
      const { wrangler, deps } = await installed()
      wrangler.workersDevUrl = null

      // #when
      const result = await runSetup(deps(wrangler), OPTIONS)

      // #then
      expect(result.apiUrl).toBe('https://pancakemaker-api.me.workers.dev')
    })

    it('stay on custom domains', async () => {
      // #given
      const custom = {
        appUrl: 'https://money.example.com',
        apiUrl: 'https://api.money.example.com',
      }
      const { wrangler, deps } = await installed(custom)

      // #when
      const result = await runSetup(deps(wrangler), OPTIONS)

      // #then
      expect(result).toMatchObject(custom)
    })
  })

  it('needs the Resend key before changing anything when email is turned on', async () => {
    await expect(
      runSetup(makeDeps(new FakeWrangler()), {
        ...FIRST_RUN,
        withEmail: true,
        emailFrom: 'Ledger <signin@example.org>',
      }),
    ).rejects.toThrow('RESEND_API_KEY')
  })

  it('stores the Resend key from the environment', async () => {
    // #given
    const wrangler = new FakeWrangler()

    // #when
    await runSetup(makeDeps(wrangler, undefined, { env: { RESEND_API_KEY: 're_test' } }), {
      ...FIRST_RUN,
      withEmail: true,
      emailFrom: 'Ledger <signin@example.org>',
    })

    // #then
    expect(wrangler.calls).toContain('putSecret RESEND_API_KEY')
  })

  it('warns instead of failing when the API isn’t answering yet', async () => {
    // #given
    const fetch = createFakeFetch(
      (url) => new Response('', { status: url.endsWith('/health') ? 503 : 200 }),
    )

    // #when
    const result = await runSetup(makeDeps(new FakeWrangler(), undefined, { fetch }), FIRST_RUN)

    // #then
    expect(result.warnings).toEqual([expect.stringContaining('npm run doctor')])
  })

  it('names the step that failed', async () => {
    // #given
    const wrangler = new FakeWrangler()
    wrangler.applyMigrations = async () => {
      throw new CliError('wrangler d1 migrations apply failed.')
    }

    // #then
    await expect(runSetup(makeDeps(wrangler), FIRST_RUN)).rejects.toThrow(
      'Database migrations failed',
    )
  })

  it('saves what it created before a later step fails', async () => {
    // #given
    const wrangler = new FakeWrangler()
    const memory = createMemoryFiles()
    wrangler.applyMigrations = async () => {
      throw new CliError('wrangler d1 migrations apply failed.')
    }

    // #when
    await runSetup(makeDeps(wrangler, memory.api), FIRST_RUN).catch(() => undefined)

    // #then
    expect(memory.files.state?.databaseId).toBe('uuid-pancakemaker')
  })

  it.each(['v20.19.0', 'v22.11.0'])('refuses Node %s', async (nodeVersion) => {
    // #given / #when / #then
    await expect(
      runSetup(makeDeps(new FakeWrangler(), undefined, { nodeVersion }), FIRST_RUN),
    ).rejects.toThrow('Node 22.12')
  })

  it.each(['v22.12.0', 'v24.0.0'])('accepts Node %s', async (nodeVersion) => {
    // #given / #when / #then
    await expect(
      runSetup(makeDeps(new FakeWrangler(), undefined, { nodeVersion }), FIRST_RUN),
    ).resolves.toBeDefined()
  })

  it('creates the sign-in link on the run that finishes a failed first install', async () => {
    // #given
    const wrangler = new FakeWrangler()
    const memory = createMemoryFiles()
    const deploy = wrangler.deployWorker.bind(wrangler)
    wrangler.deployWorker = async () => {
      throw new CliError('wrangler deploy failed.')
    }
    await runSetup(makeDeps(wrangler, memory.api), FIRST_RUN).catch(() => undefined)
    wrangler.deployWorker = deploy

    // #when
    const result = await runSetup(makeDeps(wrangler, memory.api), FIRST_RUN)

    // #then
    expect(result.signInLink).not.toBeNull()
  })

  it('asks for the sign-in email again until a first install finishes', async () => {
    // #given
    const wrangler = new FakeWrangler()
    const memory = createMemoryFiles()
    const deploy = wrangler.deployWorker.bind(wrangler)
    wrangler.deployWorker = async () => {
      throw new CliError('wrangler deploy failed.')
    }
    await runSetup(makeDeps(wrangler, memory.api), FIRST_RUN).catch(() => undefined)
    wrangler.deployWorker = deploy

    // #then
    await expect(runSetup(makeDeps(wrangler, memory.api), OPTIONS)).rejects.toThrow('--email')
  })

  it('stops a re-run that switches to a database name already in use', async () => {
    // #given
    const wrangler = new FakeWrangler()
    const memory = createMemoryFiles()
    await runSetup(makeDeps(wrangler, memory.api), {
      ...FIRST_RUN,
      databaseName: 'ledger-test',
    })
    wrangler.databases.push({ name: 'pancakemaker', uuid: 'prod-db' })

    // #then
    await expect(
      runSetup(makeDeps(wrangler, memory.api), { ...FIRST_RUN, databaseName: 'pancakemaker' }),
    ).rejects.toThrow('--use-existing')
  })

  it('asks for the Resend key again when an earlier run never stored it', async () => {
    // #given
    const wrangler = new FakeWrangler()
    const memory = createMemoryFiles()
    const withEmail = { ...FIRST_RUN, withEmail: true, emailFrom: 'Ledger <signin@example.org>' }
    const deploy = wrangler.deployWorker.bind(wrangler)
    wrangler.deployWorker = async () => {
      throw new CliError('wrangler deploy failed.')
    }
    await runSetup(
      makeDeps(wrangler, memory.api, { env: { RESEND_API_KEY: 're_test' } }),
      withEmail,
    ).catch(() => undefined)
    wrangler.deployWorker = deploy

    // #then
    await expect(runSetup(makeDeps(wrangler, memory.api), FIRST_RUN)).rejects.toThrow(
      'RESEND_API_KEY',
    )
  })

  it('keeps a finished install finished when an upgrade fails', async () => {
    // #given
    const wrangler = new FakeWrangler()
    const memory = createMemoryFiles()
    await runSetup(makeDeps(wrangler, memory.api), FIRST_RUN)
    const deploy = wrangler.deployWorker.bind(wrangler)
    wrangler.deployWorker = async () => {
      throw new CliError('wrangler deploy failed.')
    }
    await runSetup(makeDeps(wrangler, memory.api), OPTIONS).catch(() => undefined)
    wrangler.deployWorker = deploy

    // #when
    const result = await runSetup(makeDeps(wrangler, memory.api), OPTIONS)

    // #then
    expect(result.signInLink).toBeNull()
  })

  it('never asks a question with --yes, even in a terminal', async () => {
    // #given
    const answeringPrompter = {
      interactive: true,
      ask: async () => 'asked@example.com',
      askSecret: async () => 'asked-secret',
      close: () => {},
    }

    // #then
    await expect(
      runSetup(makeDeps(new FakeWrangler(), undefined, { prompter: answeringPrompter }), OPTIONS),
    ).rejects.toThrow('--email')
  })

  it('waits for a new Pages project to show its address', async () => {
    // #given
    const wrangler = new FakeWrangler()
    let listCalls = 0
    wrangler.createPagesProject = async (name) => {
      wrangler.calls.push(`createPagesProject ${name}`)
      wrangler.projects.push({ name, domains: [] })
    }
    wrangler.listPagesProjects = async () => {
      listCalls += 1
      return listCalls < 4
        ? wrangler.projects
        : wrangler.projects.map((p) => ({ ...p, domains: [`${p.name}-abc.pages.dev`] }))
    }

    // #when
    const result = await runSetup(makeDeps(wrangler), FIRST_RUN)

    // #then
    expect(result.appUrl).toBe('https://pancakemaker-abc.pages.dev')
  })

  it('waits for a new database to show up', async () => {
    // #given
    const wrangler = new FakeWrangler()
    let listCalls = 0
    wrangler.createD1 = async (name) => {
      wrangler.calls.push(`createD1 ${name}`)
    }
    wrangler.listD1 = async () => {
      listCalls += 1
      return listCalls < 4 ? [] : [{ name: 'pancakemaker', uuid: 'uuid-late' }]
    }
    const memory = createMemoryFiles()

    // #when
    await runSetup(makeDeps(wrangler, memory.api), FIRST_RUN)

    // #then
    expect(memory.files.state?.databaseId).toBe('uuid-late')
  })

  it('recognizes a Pages project it created when the earlier run failed right after', async () => {
    // #given
    const wrangler = new FakeWrangler()
    const memory = createMemoryFiles()
    const list = wrangler.listPagesProjects.bind(wrangler)
    wrangler.listPagesProjects = async () => wrangler.projects.map((p) => ({ ...p, domains: [] }))
    await runSetup(makeDeps(wrangler, memory.api), FIRST_RUN).catch(() => undefined)
    wrangler.listPagesProjects = list

    // #when
    const result = await runSetup(makeDeps(wrangler, memory.api), FIRST_RUN)

    // #then
    expect(result.appUrl).toBe('https://pancakemaker-abc.pages.dev')
  })

  it('asks for a sign-in email when a finished install moves to a new database', async () => {
    // #given
    const wrangler = new FakeWrangler()
    const memory = createMemoryFiles()
    await runSetup(makeDeps(wrangler, memory.api), FIRST_RUN)

    // #then
    await expect(
      runSetup(makeDeps(wrangler, memory.api), { ...OPTIONS, databaseName: 'ledger-two' }),
    ).rejects.toThrow('--email')
  })
})

describe('receipts', () => {
  const SCANNING: CliOptions = { ...FIRST_RUN, withScanning: true }
  const KEY_ENV = { env: { ANTHROPIC_API_KEY: 'test-key' } }

  function createdBuckets(wrangler: FakeWrangler): string[] {
    return wrangler.calls.filter((call) => call.startsWith('createBucket'))
  }

  function answering(answers: string[], questions: string[]) {
    return {
      interactive: true,
      ask: async (question: string) => {
        questions.push(question)
        return answers.shift() ?? ''
      },
      askSecret: async (question: string) => {
        questions.push(question)
        return 'test-key'
      },
      close: () => {},
    }
  }

  it('creates the bucket and stores the key when scanning is on', async () => {
    // #given
    const wrangler = new FakeWrangler()
    const memory = createMemoryFiles()

    // #when
    await runSetup(makeDeps(wrangler, memory.api, KEY_ENV), SCANNING)

    // #then
    expect(wrangler.calls).toContain('createBucket pancakemaker-receipts')
    expect(wrangler.calls).toContain('putSecret ANTHROPIC_API_KEY')
    expect(memory.files.state).toMatchObject({
      receiptsBucket: 'pancakemaker-receipts',
      receiptScanning: true,
    })
    expect(JSON.stringify(memory.files)).not.toContain('test-key')
  })

  it('stays off unless asked for', async () => {
    // #given
    const wrangler = new FakeWrangler()
    const memory = createMemoryFiles()

    // #when
    await runSetup(makeDeps(wrangler, memory.api), FIRST_RUN)

    // #then
    expect(createdBuckets(wrangler)).toEqual([])
    expect(memory.files.workerConfig).not.toContain('r2_buckets')
  })

  it('stays on when an install is updated without the flag', async () => {
    // #given
    const wrangler = new FakeWrangler()
    const memory = createMemoryFiles()
    await runSetup(makeDeps(wrangler, memory.api), { ...FIRST_RUN, withReceipts: true })
    wrangler.calls = []

    // #when
    await runSetup(makeDeps(wrangler, memory.api), OPTIONS)

    // #then
    expect(memory.files.workerConfig).toContain('pancakemaker-receipts')
    expect(createdBuckets(wrangler)).toEqual([])
  })

  it('stays on when an install moves to a new database', async () => {
    // #given
    const wrangler = new FakeWrangler()
    const memory = createMemoryFiles()
    await runSetup(makeDeps(wrangler, memory.api), { ...FIRST_RUN, withReceipts: true })

    // #when
    await runSetup(makeDeps(wrangler, memory.api), { ...FIRST_RUN, databaseName: 'ledger-two' })

    // #then
    expect(memory.files.state?.receiptsBucket).toBe('pancakemaker-receipts')
  })

  it('creates nothing when R2 is off', async () => {
    // #given
    const wrangler = new FakeWrangler()
    wrangler.r2Enabled = false

    // #when
    const setup = runSetup(makeDeps(wrangler), { ...FIRST_RUN, withReceipts: true })

    // #then
    await expect(setup).rejects.toThrow('R2 isn’t turned on')
    expect(wrangler.calls).toEqual(['useAccount acc-1'])
  })

  it('creates nothing when R2 is off, even with --use-existing', async () => {
    // #given
    const wrangler = new FakeWrangler()
    wrangler.r2Enabled = false

    // #when
    const setup = runSetup(makeDeps(wrangler), {
      ...FIRST_RUN,
      withReceipts: true,
      useExisting: true,
    })

    // #then
    await expect(setup).rejects.toThrow('R2 isn’t turned on')
    expect(wrangler.calls).toEqual(['useAccount acc-1'])
  })

  it('refuses a bucket it didn’t create', async () => {
    // #given
    const wrangler = new FakeWrangler()
    wrangler.buckets.add('pancakemaker-receipts')

    // #when
    const setup = runSetup(makeDeps(wrangler), { ...FIRST_RUN, withReceipts: true })

    // #then
    await expect(setup).rejects.toThrow('an R2 bucket "pancakemaker-receipts"')
    expect(wrangler.calls).toEqual(['useAccount acc-1'])
  })

  it('adopts an existing bucket with --use-existing', async () => {
    // #given
    const wrangler = new FakeWrangler()
    wrangler.buckets.add('pancakemaker-receipts')
    const memory = createMemoryFiles()

    // #when
    await runSetup(makeDeps(wrangler, memory.api), {
      ...FIRST_RUN,
      withReceipts: true,
      useExisting: true,
    })

    // #then
    expect(createdBuckets(wrangler)).toEqual([])
    expect(memory.files.state?.receiptsBucket).toBe('pancakemaker-receipts')
  })

  it.each([
    ['a first install', false],
    ['an update that turns receipts on', true],
  ])('recognizes its own bucket after %s fails right after creating it', async (_, installed) => {
    // #given
    const wrangler = new FakeWrangler()
    const memory = createMemoryFiles()
    if (installed) await runSetup(makeDeps(wrangler, memory.api), FIRST_RUN)
    const create = wrangler.createBucket.bind(wrangler)
    wrangler.createBucket = async (name) => {
      await create(name)
      throw new CliError('wrangler r2 bucket create failed.')
    }
    const withReceipts = { ...FIRST_RUN, withReceipts: true }
    await expect(runSetup(makeDeps(wrangler, memory.api), withReceipts)).rejects.toThrow(
      'Receipt storage failed',
    )
    wrangler.createBucket = create

    // #when
    await runSetup(makeDeps(wrangler, memory.api), withReceipts)

    // #then
    expect(createdBuckets(wrangler)).toEqual(['createBucket pancakemaker-receipts'])
    expect(memory.files.workerConfig).toContain('pancakemaker-receipts')
  })

  it('turns scanning on later for an existing install', async () => {
    // #given
    const wrangler = new FakeWrangler()
    const memory = createMemoryFiles()
    await runSetup(makeDeps(wrangler, memory.api), { ...FIRST_RUN, withReceipts: true })
    wrangler.workers.add('pancakemaker-api')
    wrangler.calls = []

    // #when
    await runSetup(makeDeps(wrangler, memory.api, KEY_ENV), { ...OPTIONS, withScanning: true })

    // #then
    expect(wrangler.calls).toContain('putSecret ANTHROPIC_API_KEY')
    expect(createdBuckets(wrangler)).toEqual([])
    expect(memory.files.state?.receiptScanning).toBe(true)
  })

  it('needs the Anthropic key before changing anything when scanning is turned on', async () => {
    // #given
    const wrangler = new FakeWrangler()

    // #when
    const setup = runSetup(makeDeps(wrangler), SCANNING)

    // #then
    await expect(setup).rejects.toThrow('ANTHROPIC_API_KEY')
    expect(wrangler.calls).toEqual(['useAccount acc-1'])
  })

  it('doesn’t ask for a key the Worker already has', async () => {
    // #given
    const wrangler = new FakeWrangler()
    const memory = createMemoryFiles()
    await runSetup(makeDeps(wrangler, memory.api, KEY_ENV), SCANNING)
    wrangler.workers.add('pancakemaker-api')
    wrangler.calls = []

    // #when
    await runSetup(makeDeps(wrangler, memory.api), OPTIONS)

    // #then
    expect(wrangler.calls).not.toContain('putSecret ANTHROPIC_API_KEY')
  })

  describe('a later run with a different Anthropic key in the environment', () => {
    const OTHER_KEY = 'other-key'

    async function rerun(options: CliOptions) {
      const wrangler = new FakeWrangler()
      const memory = createMemoryFiles()
      await runSetup(makeDeps(wrangler, memory.api, KEY_ENV), SCANNING)
      wrangler.workers.add('pancakemaker-api')
      wrangler.calls = []
      const lines: string[] = []
      await runSetup(
        makeDeps(wrangler, memory.api, {
          env: { ANTHROPIC_API_KEY: OTHER_KEY },
          log: (line) => lines.push(line),
        }),
        options,
      )
      return { wrangler, output: lines.join('\n') }
    }

    it('keeps the stored key on a plain update', async () => {
      // #when
      const { wrangler } = await rerun(OPTIONS)

      // #then
      expect(wrangler.calls).not.toContain('putSecret ANTHROPIC_API_KEY')
    })

    it('replaces it with --with-scanning, and says so without showing it', async () => {
      // #when
      const { wrangler, output } = await rerun({ ...OPTIONS, withScanning: true })

      // #then
      expect(wrangler.calls).toContain('putSecret ANTHROPIC_API_KEY')
      expect(output).toContain('Replaced the stored Anthropic API key')
      expect(output).not.toContain(OTHER_KEY)
    })
  })

  it('takes the key from the environment when the Worker has none', async () => {
    // #given
    const wrangler = new FakeWrangler()
    const memory = createMemoryFiles()
    await runSetup(makeDeps(wrangler, memory.api, KEY_ENV), SCANNING)
    wrangler.workers.add('pancakemaker-api')
    wrangler.secrets.get('pancakemaker-api')?.delete('ANTHROPIC_API_KEY')
    wrangler.calls = []
    const lines: string[] = []

    // #when
    await runSetup(
      makeDeps(wrangler, memory.api, { ...KEY_ENV, log: (line) => lines.push(line) }),
      OPTIONS,
    )

    // #then
    expect(wrangler.calls).toContain('putSecret ANTHROPIC_API_KEY')
    expect(lines.join('\n')).not.toContain('Replaced')
  })

  it('still updates the Resend key from the environment on a plain update', async () => {
    // #given
    const wrangler = new FakeWrangler()
    const memory = createMemoryFiles()
    const env = { env: { RESEND_API_KEY: 're_test' } }
    await runSetup(makeDeps(wrangler, memory.api, env), {
      ...FIRST_RUN,
      withEmail: true,
      emailFrom: 'Ledger <signin@example.org>',
    })
    wrangler.workers.add('pancakemaker-api')
    wrangler.calls = []

    // #when
    await runSetup(makeDeps(wrangler, memory.api, env), OPTIONS)

    // #then
    expect(wrangler.calls).toContain('putSecret RESEND_API_KEY')
  })

  it('ignores a key in the environment when scanning is off', async () => {
    // #given
    const wrangler = new FakeWrangler()

    // #when
    await runSetup(makeDeps(wrangler, undefined, KEY_ENV), { ...FIRST_RUN, withReceipts: true })

    // #then
    expect(wrangler.calls).not.toContain('putSecret ANTHROPIC_API_KEY')
  })

  it('keeps the key out of logs and errors when storing it fails', async () => {
    // #given
    const wrangler = new FakeWrangler()
    const lines: string[] = []
    wrangler.putSecret = async () => {
      throw new CliError('wrangler secret put failed.')
    }

    // #when
    const error = await runSetup(
      makeDeps(wrangler, undefined, { ...KEY_ENV, log: (line) => lines.push(line) }),
      SCANNING,
    ).catch((cause: unknown) => cause)

    // #then
    expect(error).toBeInstanceOf(CliError)
    expect(`${String(error)} ${(error as CliError).hint} ${lines.join(' ')}`).not.toContain(
      'test-key',
    )
  })

  it('asks about receipts and scanning on a first install in a terminal', async () => {
    // #given
    const wrangler = new FakeWrangler()
    const memory = createMemoryFiles()
    const questions: string[] = []
    const prompter = answering(['n', 'y', 'y'], questions)

    // #when
    await runSetup(makeDeps(wrangler, memory.api, { prompter }), {
      ...FIRST_RUN,
      yes: false,
    })

    // #then
    expect(memory.files.state).toMatchObject({
      receiptsBucket: 'pancakemaker-receipts',
      receiptScanning: true,
    })
    expect(questions.at(-1)).toBe('Anthropic API key (hidden): ')
  })

  it('never asks about receipts again once an install is finished', async () => {
    // #given
    const wrangler = new FakeWrangler()
    const memory = createMemoryFiles()
    await runSetup(makeDeps(wrangler, memory.api), FIRST_RUN)
    const questions: string[] = []

    // #when
    await runSetup(makeDeps(wrangler, memory.api, { prompter: answering([], questions) }), {
      ...OPTIONS,
      yes: false,
    })

    // #then
    expect(questions).toEqual([])
  })
})

describe('AI connection', () => {
  const WITH_AI: CliOptions = { ...FIRST_RUN, withAi: true }
  const TITLE = 'pancakemaker-api-ai-access'
  const CREATE = `createKvNamespace ${TITLE}`
  const API = 'https://pancakemaker-api.me.workers.dev'
  const QUESTION =
    'Let people connect their own AI app, such as Claude, to their expenses? It may need Cloudflare’s paid Workers plan ($5 a month). (y/N) '

  interface DeployedConfig {
    vars: Record<string, string>
    kv_namespaces?: { binding: string; id: string }[]
    durable_objects?: unknown
    migrations?: unknown
    triggers?: unknown
  }

  function createInstall() {
    const wrangler = new FakeWrangler()
    const memory = createMemoryFiles()
    const deployed: DeployedConfig[] = []
    const deploy = wrangler.deployWorker.bind(wrangler)
    wrangler.deployWorker = async () => {
      const text = memory.files.workerConfig
      deployed.push(JSON.parse(text.slice(text.indexOf('\n') + 1)) as DeployedConfig)
      return deploy()
    }
    const run = (options: CliOptions, overrides: Partial<SetupDeps> = {}) =>
      runSetup(makeDeps(wrangler, memory.api, overrides), options)
    return { wrangler, memory, deployed, run }
  }

  function namespaceCalls(wrangler: FakeWrangler): string[] {
    return wrangler.calls.filter((call) => call.startsWith('createKvNamespace'))
  }

  function answering(answers: string[], questions: string[]) {
    return {
      interactive: true,
      ask: async (question: string) => {
        questions.push(question)
        return answers.shift() ?? ''
      },
      askSecret: async () => '',
      close: () => {},
    }
  }

  it('deploys again with the address once a first install knows it', async () => {
    // #given
    const { deployed, memory, run } = createInstall()
    const lines: string[] = []

    // #when
    const result = await run(WITH_AI, { log: (line) => lines.push(line) })

    // #then
    expect(deployed.map((config) => config.vars.API_URL)).toEqual([undefined, API])
    expect(deployed[1].kv_namespaces).toEqual([{ binding: 'OAUTH_KV', id: 'kv-1' }])
    expect(memory.files.state).toMatchObject({
      aiConnection: true,
      aiNamespaceId: 'kv-1',
      apiUrl: API,
    })
    expect(result.aiConnection).toBe(true)
    expect(lines.join('\n')).toContain('Deploying again')
  })

  it('deploys once when --api-url gives the address', async () => {
    // #given
    const { deployed, run } = createInstall()

    // #when
    await run({ ...WITH_AI, apiUrl: 'https://api.money.example.com' })

    // #then
    expect(deployed.map((config) => config.vars.API_URL)).toEqual(['https://api.money.example.com'])
  })

  it('deploys again when the workers.dev address changed', async () => {
    // #given
    const { wrangler, deployed, run } = createInstall()
    await run(WITH_AI)
    deployed.length = 0
    wrangler.workersDevUrl = 'https://pancakemaker-api.new.workers.dev'

    // #when
    await run(OPTIONS)

    // #then
    expect(deployed.map((config) => config.vars.API_URL)).toEqual([
      API,
      'https://pancakemaker-api.new.workers.dev',
    ])
  })

  it('finishes with the right address after the second deploy failed', async () => {
    // #given
    const { wrangler, deployed, run } = createInstall()
    const deploy = wrangler.deployWorker
    wrangler.deployWorker = async () => {
      if (deployed.length === 1) throw new CliError('wrangler deploy failed.')
      return deploy()
    }
    await expect(run(WITH_AI)).rejects.toThrow('Worker deploy failed')
    wrangler.deployWorker = deploy
    deployed.length = 0

    // #when
    await run(FIRST_RUN)

    // #then
    expect(deployed.map((config) => config.vars.API_URL)).toEqual([API])
  })

  it('writes the same config as before when it was never turned on', async () => {
    // #given
    const { wrangler, memory, deployed, run } = createInstall()

    // #when
    const result = await run(FIRST_RUN)

    // #then
    expect(memory.files.workerConfig)
      .toBe(`// Generated by npm run setup from .selfhost.json. Change settings with setup flags.
{
  "name": "pancakemaker-api",
  "main": "src/worker.ts",
  "compatibility_date": "2025-02-01",
  "compatibility_flags": [
    "nodejs_compat",
    "global_fetch_strictly_public",
    "enhanced_error_serialization"
  ],
  "workers_dev": true,
  "vars": {
    "ENVIRONMENT": "production",
    "APP_URL": "https://pancakemaker-abc.pages.dev"
  },
  "d1_databases": [
    {
      "binding": "DB",
      "database_name": "pancakemaker",
      "database_id": "uuid-pancakemaker",
      "migrations_dir": "migrations"
    }
  ],
  "ratelimits": [
    {
      "name": "SIGN_IN_LIMITER",
      "namespace_id": "20261222",
      "simple": {
        "limit": 20,
        "period": 60
      }
    }
  ]
}
`)
    expect(deployed).toHaveLength(1)
    expect(namespaceCalls(wrangler)).toEqual([])
    expect(result.aiConnection).toBe(false)
  })

  it('stays on with the same namespace and one deploy on a later run', async () => {
    // #given
    const { wrangler, deployed, run } = createInstall()
    await run(WITH_AI)
    wrangler.calls = []
    deployed.length = 0

    // #when
    await run(OPTIONS)

    // #then
    expect(namespaceCalls(wrangler)).toEqual([])
    expect(deployed).toHaveLength(1)
    expect(deployed[0]).toMatchObject({
      vars: { API_URL: API },
      kv_namespaces: [{ binding: 'OAUTH_KV', id: 'kv-1' }],
    })
  })

  it('turns on later for a finished install', async () => {
    // #given
    const { wrangler, deployed, run } = createInstall()
    await run(FIRST_RUN)
    deployed.length = 0

    // #when
    await run({ ...OPTIONS, withAi: true })

    // #then
    expect(namespaceCalls(wrangler)).toEqual([CREATE])
    expect(deployed.map((config) => config.vars.API_URL)).toEqual([API])
  })

  it('uses the saved namespace even if it was renamed', async () => {
    // #given
    const { wrangler, memory, run } = createInstall()
    await run(WITH_AI)
    wrangler.namespaces = [
      { id: 'kv-other', title: TITLE },
      { id: 'kv-1', title: 'renamed' },
    ]

    // #when
    await run(OPTIONS)

    // #then
    expect(memory.files.state?.aiNamespaceId).toBe('kv-1')
  })

  it('replaces a namespace that was deleted', async () => {
    // #given
    const { wrangler, memory, run } = createInstall()
    await run(WITH_AI)
    wrangler.namespaces = [{ id: 'kv-unrelated', title: 'something-else' }]
    wrangler.calls = []

    // #when
    await run(OPTIONS)

    // #then
    expect(namespaceCalls(wrangler)).toEqual([CREATE])
    expect(memory.files.state?.aiNamespaceId).toBe('kv-2')
  })

  it('waits for a new namespace to show up', async () => {
    // #given
    const { wrangler, memory, run } = createInstall()
    let listsAfterCreate = 0
    const list = wrangler.listKvNamespaces.bind(wrangler)
    wrangler.listKvNamespaces = async () => {
      if (namespaceCalls(wrangler).length > 0) listsAfterCreate += 1
      return listsAfterCreate < 3 ? [] : list()
    }

    // #when
    await run(WITH_AI)

    // #then
    expect(memory.files.state?.aiNamespaceId).toBe('kv-1')
    expect(namespaceCalls(wrangler)).toEqual([CREATE])
  })

  it('refuses a namespace it didn’t create', async () => {
    // #given
    const { wrangler, run } = createInstall()
    wrangler.namespaces = [{ id: 'kv-earlier', title: TITLE }]

    // #when
    const setup = run(WITH_AI)

    // #then
    await expect(setup).rejects.toThrow(`a KV namespace "${TITLE}"`)
    await expect(setup).rejects.toThrow('--use-existing')
    expect(wrangler.calls).toEqual(['useAccount acc-1'])
  })

  it('adopts an existing namespace with --use-existing', async () => {
    // #given
    const { wrangler, memory, run } = createInstall()
    wrangler.namespaces = [{ id: 'kv-earlier', title: TITLE }]

    // #when
    await run({ ...WITH_AI, useExisting: true })

    // #then
    expect(namespaceCalls(wrangler)).toEqual([])
    expect(memory.files.state?.aiNamespaceId).toBe('kv-earlier')
  })

  it.each([
    ['a first install', false],
    ['an update that turns it on', true],
  ])(
    'recognizes its own namespace after %s fails right after creating it',
    async (_, installed) => {
      // #given
      const { wrangler, memory, run } = createInstall()
      if (installed) await run(FIRST_RUN)
      const create = wrangler.createKvNamespace.bind(wrangler)
      wrangler.createKvNamespace = async (title) => {
        await create(title)
        throw new CliError('wrangler kv namespace create failed.')
      }
      await expect(run(WITH_AI)).rejects.toThrow('AI connection storage failed')
      wrangler.createKvNamespace = create

      // #when
      await run(FIRST_RUN)

      // #then
      expect(namespaceCalls(wrangler)).toEqual([CREATE])
      expect(memory.files.state).toMatchObject({ aiConnection: true, aiNamespaceId: 'kv-1' })
    },
  )

  it('keeps the ledger, the cleanup and the namespace ID when turned off', async () => {
    // #given
    const { wrangler, memory, deployed, run } = createInstall()
    await run(WITH_AI)
    deployed.length = 0

    // #when
    const result = await run({ ...OPTIONS, withoutAi: true })

    // #then
    expect(deployed).toHaveLength(1)
    expect(deployed[0]).toMatchObject({
      durable_objects: { bindings: [{ name: 'AI_LEDGER', class_name: 'AiLedger' }] },
      migrations: [{ tag: 'v1', new_sqlite_classes: ['AiLedger'] }],
      triggers: { crons: ['17 3 * * *'] },
    })
    expect(deployed[0].kv_namespaces).toBeUndefined()
    expect(deployed[0].vars.API_URL).toBeUndefined()
    expect(memory.files.state).toMatchObject({ aiConnection: false, aiNamespaceId: 'kv-1' })
    expect(wrangler.namespaces).toHaveLength(1)
    expect(result.aiConnection).toBe(false)
  })

  it('stays off on a later run', async () => {
    // #given
    const { memory, run } = createInstall()
    await run(WITH_AI)
    await run({ ...OPTIONS, withoutAi: true })

    // #when
    await run(OPTIONS)

    // #then
    expect(memory.files.state).toMatchObject({ aiConnection: false, aiNamespaceId: 'kv-1' })
  })

  it('reports turning it off only on the run that was told to', async () => {
    // #given
    const { run } = createInstall()

    // #when
    const results = [
      await run(WITH_AI),
      await run({ ...OPTIONS, withoutAi: true }),
      await run(OPTIONS),
    ]

    // #then
    expect(results.map((result) => result.aiTurnedOff)).toEqual([false, true, false])
  })

  it('doesn’t report turning it off when it was never on', async () => {
    // #given
    const { run } = createInstall()
    await run(FIRST_RUN)

    // #when
    const result = await run({ ...OPTIONS, withoutAi: true })

    // #then
    expect(result.aiTurnedOff).toBe(false)
  })

  it('lets the doctor find a connection that is still on because the deploy failed', async () => {
    // #given
    const { wrangler, memory, run } = createInstall()
    await run(WITH_AI)
    wrangler.deployWorker = async () => {
      throw new CliError('wrangler deploy failed.')
    }
    await expect(run({ ...OPTIONS, withoutAi: true })).rejects.toThrow('Worker deploy failed')

    // #when
    const results = await runDoctor({
      wrangler,
      fetch: createFakeFetch(() => Response.json({ status: 'ok', ai: true })),
      loadState: memory.api.loadState,
    })

    // #then
    expect(results).toContainEqual({
      name: 'AI connection is off',
      ok: false,
      fix: 'Run npm run setup',
    })
  })

  it('brings the same namespace back when turned on again', async () => {
    // #given
    const { wrangler, deployed, run } = createInstall()
    await run(WITH_AI)
    await run({ ...OPTIONS, withoutAi: true })

    // #when
    await run({ ...OPTIONS, withAi: true })

    // #then
    expect(namespaceCalls(wrangler)).toEqual([CREATE])
    expect(deployed.at(-1)?.kv_namespaces).toEqual([{ binding: 'OAUTH_KV', id: 'kv-1' }])
  })

  it('changes nothing with --without-ai when it was never on', async () => {
    // #given
    const { memory, run } = createInstall()
    await run(FIRST_RUN)
    const before = JSON.stringify(memory.files)

    // #when
    await run({ ...OPTIONS, withoutAi: true })

    // #then
    expect(JSON.stringify(memory.files)).toBe(before)
  })

  it('stays on when an install moves to a new database', async () => {
    // #given
    const { memory, run } = createInstall()
    await run(WITH_AI)

    // #when
    await run({ ...FIRST_RUN, databaseName: 'ledger-two' })

    // #then
    expect(memory.files.state).toMatchObject({ aiConnection: true, aiNamespaceId: 'kv-1' })
  })

  it('doesn’t carry over to another Worker name', async () => {
    // #given
    const { memory, run } = createInstall()
    await run(WITH_AI)

    // #when
    await run({ ...FIRST_RUN, workerName: 'second-api' })

    // #then
    expect(memory.files.state?.aiConnection).toBeUndefined()
    expect(memory.files.state?.aiNamespaceId).toBeUndefined()
  })

  it('gives another Worker name its own namespace', async () => {
    // #given
    const { memory, run } = createInstall()
    await run(WITH_AI)

    // #when
    await run({ ...WITH_AI, workerName: 'second-api' })

    // #then
    expect(memory.files.state?.aiNamespaceId).toBe('kv-2')
  })

  it('refuses a namespace of another Worker name it didn’t create', async () => {
    // #given
    const { wrangler, run } = createInstall()
    await run(WITH_AI)
    wrangler.namespaces.push({ id: 'kv-earlier', title: 'second-api-ai-access' })

    // #then
    await expect(run({ ...WITH_AI, workerName: 'second-api' })).rejects.toThrow(
      'a KV namespace "second-api-ai-access"',
    )
  })

  it('leaves an “off” behind when moving to another account', async () => {
    // #given
    const { wrangler, memory, run } = createInstall()
    await run(WITH_AI)
    await run({ ...OPTIONS, withoutAi: true })
    wrangler.accounts = [{ id: 'acc-2', name: 'Family' }]

    // #when
    await run({ ...FIRST_RUN, accountId: 'acc-2', useExisting: true })

    // #then
    expect(memory.files.state?.aiConnection).toBeUndefined()
    expect(memory.files.state?.aiNamespaceId).toBeUndefined()
  })

  it('keeps --api-url when a first install that stopped early is run again without it', async () => {
    // #given
    const { wrangler, run } = createInstall()
    const create = wrangler.createPagesProject.bind(wrangler)
    wrangler.createPagesProject = async () => {
      throw new CliError('wrangler pages project create failed.')
    }
    await run({ ...FIRST_RUN, apiUrl: 'https://api.money.example.com' }).catch(() => undefined)
    wrangler.createPagesProject = create

    // #when
    const result = await run(FIRST_RUN)

    // #then
    expect(result.apiUrl).toBe('https://api.money.example.com')
  })

  describe('with --use-existing', () => {
    const ADOPT: CliOptions = { ...FIRST_RUN, useExisting: true }
    const TURNED_OFF = `  This Worker has had the AI connection before (KV namespace "${TITLE}" exists). It’s off after this run. To turn it back on: npm run setup -- --with-ai --use-existing`
    const UNKNOWN =
      '  Couldn’t check whether the AI connection was on for this Worker. If it was, it’s off after this run. To turn it back on: npm run setup -- --with-ai --use-existing'

    async function linesOf(
      install: ReturnType<typeof createInstall>,
      options: CliOptions,
    ): Promise<string[]> {
      const lines: string[] = []
      await install.run(options, { log: (line) => lines.push(line) })
      return lines
    }

    function withNamespace() {
      const install = createInstall()
      install.wrangler.namespaces = [{ id: 'kv-earlier', title: TITLE }]
      return install
    }

    it('says the connection is off when it has no saved choice for it', async () => {
      // #when
      const lines = await linesOf(withNamespace(), ADOPT)

      // #then
      expect(lines.filter((line) => line === TURNED_OFF)).toHaveLength(1)
    })

    it.each([
      ['--with-ai', { withAi: true }],
      ['--without-ai', { withoutAi: true }],
    ])('says nothing about turning it off with %s', async (_, flag) => {
      // #when
      const lines = await linesOf(withNamespace(), { ...ADOPT, ...flag })

      // #then
      expect(lines).not.toContain(TURNED_OFF)
    })

    it.each([
      ['it found the connection', false],
      ['it couldn’t look', true],
    ])('turns it back on with the flags it names when %s', async (_, lookupFails) => {
      // #given
      const install = withNamespace()
      const list = install.wrangler.listKvNamespaces.bind(install.wrangler)
      if (lookupFails) {
        install.wrangler.listKvNamespaces = async () => {
          throw new CliError('wrangler kv namespace list failed.')
        }
      }
      const lines = await linesOf(install, ADOPT)
      install.wrangler.listKvNamespaces = list
      const advice = lines.find((line) => line.includes('--with-ai')) ?? ''
      const flags = advice.match(/--[a-z][a-z-]*/g) ?? []

      // #when
      await install.run(parseCliArgs(['setup', '--yes', ...flags]).options)

      // #then
      expect(install.memory.files.state).toMatchObject({
        aiConnection: true,
        aiNamespaceId: 'kv-earlier',
      })
    })

    it('says nothing when the account has no such namespace', async () => {
      // #when
      const lines = await linesOf(createInstall(), ADOPT)

      // #then
      expect(lines).not.toContain(TURNED_OFF)
    })

    it('says nothing when it was already turned off here', async () => {
      // #given
      const install = createInstall()
      await install.run(WITH_AI)
      await install.run({ ...OPTIONS, withoutAi: true })

      // #when
      const lines = await linesOf(install, { ...OPTIONS, useExisting: true })

      // #then
      expect(lines).not.toContain(TURNED_OFF)
    })

    it('goes on when it can’t look, and says so', async () => {
      // #given
      const install = createInstall()
      install.wrangler.listKvNamespaces = async () => {
        throw new CliError('wrangler kv namespace list failed.')
      }

      // #when
      const lines = await linesOf(install, ADOPT)

      // #then
      const at = lines.indexOf(UNKNOWN)
      expect(lines.slice(at, at + 2)).toEqual([
        UNKNOWN,
        '  If you never turned it on, ignore this.',
      ])
      expect(install.deployed).toHaveLength(1)
    })

    it('stops before creating anything when it is on and KV can’t be reached', async () => {
      // #given
      const { wrangler, run } = createInstall()
      wrangler.listKvNamespaces = async () => {
        throw new CliError('wrangler kv namespace list failed.')
      }

      // #when
      const setup = run({ ...ADOPT, withAi: true })

      // #then
      await expect(setup).rejects.toThrow('AI connection storage check failed')
      expect(wrangler.calls).toEqual(['useAccount acc-1'])
    })
  })

  it('doesn’t look for namespaces without --use-existing while it is off', async () => {
    // #given
    const { wrangler, run } = createInstall()
    wrangler.listKvNamespaces = async () => {
      throw new CliError('wrangler kv namespace list failed.')
    }

    // #then
    await expect(run(FIRST_RUN)).resolves.toMatchObject({ aiConnection: false })
  })

  describe('with a saved API address', () => {
    async function installedAt(apiUrl: string) {
      const install = createInstall()
      await install.run(FIRST_RUN)
      if (install.memory.files.state) install.memory.files.state.apiUrl = apiUrl
      install.wrangler.calls = []
      return install
    }

    it.each([
      'http://api.money.example.com',
      'https://api.money.example.com/v1',
      'https://api.money.example.com/',
      'api.money.example.com',
    ])('that is %s, stops before creating anything', async (apiUrl) => {
      // #given
      const { wrangler, run } = await installedAt(apiUrl)

      // #when
      const setup = run({ ...OPTIONS, withAi: true })

      // #then
      await expect(setup).rejects.toThrow(CliError)
      await expect(setup).rejects.toThrow('--api-url')
      expect(wrangler.calls).toEqual(['useAccount acc-1'])
    })

    it.each([
      ['https://API.Money.example.com', 'https://api.money.example.com'],
      ['https://api.money.example.com:443', 'https://api.money.example.com'],
      ['https://api.money.example.com/v1', 'https://api.money.example.com'],
      ['http://api.money.example.com', 'https://api.money.example.com'],
      ['api.money.example.com', 'https://api.example.com'],
      ['api.money.example.com:443', 'https://api.example.com'],
    ])('that is %s, suggests %s', async (apiUrl, expected) => {
      // #given
      const { run } = await installedAt(apiUrl)

      // #then
      await expect(run({ ...OPTIONS, withAi: true })).rejects.toThrow(`--api-url ${expected}.`)
    })

    it('that is wrong, keeps the --api-url of a run that stopped early', async () => {
      // #given
      const { wrangler, deployed, run } = await installedAt('https://api.money.example.com/v1')
      const list = wrangler.listPagesProjects.bind(wrangler)
      wrangler.listPagesProjects = async () => {
        throw new CliError('wrangler pages project list failed.')
      }
      const right = { ...OPTIONS, withAi: true, apiUrl: 'https://api.money.example.com' }
      await expect(run(right)).rejects.toThrow('Frontend project failed')
      wrangler.listPagesProjects = list

      // #when
      await run(OPTIONS)

      // #then
      expect(deployed.at(-1)?.vars.API_URL).toBe('https://api.money.example.com')
    })

    it('that is wrong, uses --api-url instead', async () => {
      // #given
      const { deployed, run } = await installedAt('https://api.money.example.com/v1')

      // #when
      await run({ ...OPTIONS, withAi: true, apiUrl: 'https://api.money.example.com' })

      // #then
      expect(deployed.at(-1)?.vars.API_URL).toBe('https://api.money.example.com')
    })

    it('that is wrong, goes on while the AI connection is off', async () => {
      // #given
      const { run } = await installedAt('https://api.money.example.com/v1')

      // #then
      await expect(run(OPTIONS)).resolves.toMatchObject({ aiConnection: false })
    })
  })

  it('asks after the receipts question on a first install in a terminal', async () => {
    // #given
    const { memory, run } = createInstall()
    const questions: string[] = []

    // #when
    await run({ ...FIRST_RUN, yes: false }, { prompter: answering(['n', 'n', 'y'], questions) })

    // #then
    expect(questions).toHaveLength(3)
    expect(questions[1]).toContain('Keep receipts')
    expect(questions[2]).toBe(QUESTION)
    expect(memory.files.state?.aiConnection).toBe(true)
  })

  it('stays off when the question is answered with Enter', async () => {
    // #given
    const { memory, run } = createInstall()

    // #when
    await run({ ...FIRST_RUN, yes: false }, { prompter: answering([], []) })

    // #then
    expect(memory.files.state?.aiConnection).toBeUndefined()
  })

  it.each([{ withAi: true }, { withoutAi: true }])('doesn’t ask with %o', async (flag) => {
    // #given
    const { run } = createInstall()
    const questions: string[] = []

    // #when
    await run({ ...FIRST_RUN, ...flag, yes: false }, { prompter: answering([], questions) })

    // #then
    expect(questions).not.toContain(QUESTION)
  })

  it('never asks once an install is finished', async () => {
    // #given
    const { run } = createInstall()
    await run(FIRST_RUN)
    const questions: string[] = []

    // #when
    await run({ ...OPTIONS, yes: false }, { prompter: answering([], questions) })

    // #then
    expect(questions).toEqual([])
  })
})
