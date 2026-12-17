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
