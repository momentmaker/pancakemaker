import { describe, it, expect } from 'vitest'
import { PassThrough } from 'node:stream'
import type { CliOptions } from './args.js'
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

  it('requires Node 22', async () => {
    await expect(
      runSetup(makeDeps(new FakeWrangler(), undefined, { nodeVersion: 'v20.11.0' }), FIRST_RUN),
    ).rejects.toThrow('Node 22')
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
