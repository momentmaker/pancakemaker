import { existsSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it, expect } from 'vitest'
import { repoPaths } from './paths.js'
import type { CommandRunner, RunOptions, RunResult } from './process.js'
import {
  createWrangler,
  parseD1List,
  parsePagesProjects,
  parseSecretNames,
  parseDeployRecord,
  parseWhoami,
  reportsPendingMigrations,
  resolveWranglerBin,
} from './wrangler.js'

const PATHS = repoPaths('/repo')
const BIN = '/repo/node_modules/wrangler/bin/wrangler.js'

function recordingRunner(result: Partial<RunResult> = {}) {
  const calls: { command: string; args: string[]; options: RunOptions }[] = []
  const run: CommandRunner = async (command, args, options) => {
    calls.push({ command, args, options })
    return { code: 0, stdout: '', stderr: '', ...result }
  }
  return { run, calls }
}

function wranglerWith(result: Partial<RunResult> = {}) {
  const { run, calls } = recordingRunner(result)
  return {
    wrangler: createWrangler({ run, nodePath: '/node', wranglerBin: BIN, paths: PATHS }),
    calls,
  }
}

describe('R2 buckets', () => {
  it('knows a missing bucket from a failed check', async () => {
    // #given
    const missing = wranglerWith({
      code: 1,
      stderr: 'The specified bucket does not exist. [code: 10006]',
    })
    const broken = wranglerWith({ code: 1, stderr: 'Authentication error [code: 10000]' })

    // #then
    expect(await missing.wrangler.bucketExists('b')).toBe(false)
    await expect(broken.wrangler.bucketExists('b')).rejects.toThrow('Couldn’t check')
  })

  it('doesn’t take an unrelated “not found” for a missing bucket', async () => {
    // #given
    const { wrangler } = wranglerWith({ code: 1, stderr: 'Account not found [code: 7003]' })

    // #then
    await expect(wrangler.bucketExists('b')).rejects.toThrow('Couldn’t check')
  })

  it('explains how to turn on R2', async () => {
    // #given
    const { wrangler } = wranglerWith({
      code: 1,
      stderr: 'Please enable R2 through the Cloudflare Dashboard. [code: 10042]',
    })

    // #then
    await expect(wrangler.bucketExists('b')).rejects.toThrow('R2 isn’t turned on')
  })
})

describe('KV namespaces', () => {
  it('lists the account’s namespaces without a config', async () => {
    // #given
    const { wrangler, calls } = wranglerWith({
      stdout: `[
  {
    "id": "0f2ac74b498b48028cb68387c421e279",
    "title": "pancakemaker-api-ai-access",
    "supports_url_encoding": true
  }
]
`,
    })

    // #when
    const namespaces = await wrangler.listKvNamespaces()

    // #then
    expect(namespaces).toEqual([
      { id: '0f2ac74b498b48028cb68387c421e279', title: 'pancakemaker-api-ai-access' },
    ])
    expect({ args: calls[0].args, cwd: calls[0].options.cwd }).toEqual({
      args: [BIN, 'kv', 'namespace', 'list'],
      cwd: PATHS.webDir,
    })
  })

  it('creates a namespace without a config', async () => {
    // #given
    const { wrangler, calls } = wranglerWith({
      stdout: `🌀 Creating namespace with title "pancakemaker-api-ai-access"
✨ Success!
To access your new KV Namespace in your Worker, add the following snippet to your configuration file:
{
  "kv_namespaces": [
    {
      "binding": "pancakemaker_api_ai_access",
      "id": "0f2ac74b498b48028cb68387c421e279"
    }
  ]
}
`,
    })

    // #when
    await wrangler.createKvNamespace('pancakemaker-api-ai-access')

    // #then
    expect({ args: calls[0].args, cwd: calls[0].options.cwd }).toEqual({
      args: [BIN, 'kv', 'namespace', 'create', 'pancakemaker-api-ai-access'],
      cwd: PATHS.webDir,
    })
  })

  it('reports a namespace it can’t create', async () => {
    // #given
    const { wrangler } = wranglerWith({
      code: 1,
      stderr: 'A KV namespace with the title "pancakemaker-api-ai-access" already exists.',
    })

    // #then
    await expect(wrangler.createKvNamespace('pancakemaker-api-ai-access')).rejects.toThrow(
      'wrangler kv namespace create failed.',
    )
  })
})

describe('wrangler output parsers', () => {
  it('reads the login and its accounts', () => {
    // #given
    const stdout = JSON.stringify({
      loggedIn: true,
      email: 'you@example.com',
      accounts: [{ id: 'acc-1', name: 'Personal', type: 'standard' }],
    })

    // #then
    expect(parseWhoami(stdout)).toEqual({
      loggedIn: true,
      accounts: [{ id: 'acc-1', name: 'Personal' }],
    })
  })

  it('reads D1 databases', () => {
    // #given
    const stdout = JSON.stringify([{ uuid: 'uuid-1', name: 'pancakemaker', num_tables: 9 }])

    // #then
    expect(parseD1List(stdout)).toEqual([{ uuid: 'uuid-1', name: 'pancakemaker' }])
  })

  it('splits a Pages project’s domains', () => {
    // #given
    const stdout = JSON.stringify([
      {
        'Project Name': 'pancakemaker',
        'Project Domains': 'pancakemaker-abc.pages.dev, money.example.com',
      },
    ])

    // #then
    expect(parsePagesProjects(stdout)).toEqual([
      { name: 'pancakemaker', domains: ['pancakemaker-abc.pages.dev', 'money.example.com'] },
    ])
  })

  it('reads secret names', () => {
    expect(parseSecretNames('[{"name":"JWT_SECRET","type":"secret_text"}]')).toEqual(['JWT_SECRET'])
  })

  it('reads the workers.dev address from wrangler’s deploy record', () => {
    // #given
    const record = [
      JSON.stringify({ type: 'wrangler-session', version: 1 }),
      JSON.stringify({ type: 'deploy', targets: ['pancakemaker-api.me.workers.dev'] }),
    ].join('\n')

    // #then
    expect(parseDeployRecord(record)).toBe('https://pancakemaker-api.me.workers.dev')
  })

  it('returns null when the deploy record has no workers.dev address', () => {
    expect(parseDeployRecord(JSON.stringify({ type: 'deploy', targets: [] }))).toBeNull()
  })

  it('sees no pending migrations in wrangler’s all-clear message', () => {
    expect(reportsPendingMigrations('✅ No migrations to apply!')).toBe(false)
  })

  it('explains output it can’t read', () => {
    expect(() => parseD1List('Something went wrong')).toThrow('Could not read D1 databases')
  })
})

describe('createWrangler', () => {
  it('runs database commands in the Worker folder with the generated config', async () => {
    // #given
    const { wrangler, calls } = wranglerWith()

    // #when
    await wrangler.applyMigrations('pancakemaker')

    // #then
    expect({ command: calls[0].command, args: calls[0].args, cwd: calls[0].options.cwd }).toEqual({
      command: '/node',
      args: [
        BIN,
        'd1',
        'migrations',
        'apply',
        'pancakemaker',
        '--remote',
        '--config',
        PATHS.workerConfigFile,
      ],
      cwd: PATHS.workerDir,
    })
  })

  it('runs account commands in the web folder without a config', async () => {
    // #given
    const { wrangler, calls } = wranglerWith({ stdout: '[]' })

    // #when
    await wrangler.listD1()

    // #then
    expect({ args: calls[0].args, cwd: calls[0].options.cwd }).toEqual({
      args: [BIN, 'd1', 'list', '--json'],
      cwd: PATHS.webDir,
    })
  })

  it('sends the chosen account with every command', async () => {
    // #given
    const { wrangler, calls } = wranglerWith({ stdout: '[]' })
    wrangler.useAccount('acc-9')

    // #when
    await wrangler.listD1()

    // #then
    expect(calls[0].options.env).toEqual({ CLOUDFLARE_ACCOUNT_ID: 'acc-9' })
  })

  it('passes secret values through stdin, not arguments', async () => {
    // #given
    const { wrangler, calls } = wranglerWith()

    // #when
    await wrangler.putSecret('pancakemaker-api', 'JWT_SECRET', 'super-secret-value')

    // #then
    expect({
      inArgs: calls[0].args.includes('super-secret-value'),
      input: calls[0].options.input,
    }).toEqual({ inArgs: false, input: 'super-secret-value' })
  })

  it('keeps the secret value out of the error when storing it fails', async () => {
    // #given
    const { wrangler } = wranglerWith({ code: 1, stderr: 'Authentication error' })

    // #when
    const error = (await wrangler
      .putSecret('pancakemaker-api', 'RESEND_API_KEY', 're_super_secret')
      .catch((caught: unknown) => caught)) as Error & { hint?: string }

    // #then
    expect(`${error.message} ${error.hint}`).not.toContain('re_super_secret')
  })

  it('treats a failed whoami as logged out', async () => {
    // #given
    const { wrangler } = wranglerWith({ code: 1, stderr: 'Not logged in' })

    // #then
    expect(await wrangler.whoami()).toEqual({ loggedIn: false, accounts: [] })
  })

  it('reports a Worker as missing when listing its secrets fails', async () => {
    // #given
    const { wrangler } = wranglerWith({
      code: 1,
      stderr: '✘ [ERROR] Worker "pancakemaker-api" not found.',
    })

    // #then
    expect(await wrangler.workerExists('pancakemaker-api')).toBe(false)
  })

  it('reads the deployed address from the record wrangler writes', async () => {
    // #given
    const run: CommandRunner = async (_command, _args, options) => {
      writeFileSync(
        options.env?.WRANGLER_OUTPUT_FILE_PATH ?? '',
        `${JSON.stringify({ type: 'deploy', targets: ['pancakemaker-api.me.workers.dev'] })}\n`,
      )
      return { code: 0, stdout: '', stderr: '' }
    }
    const wrangler = createWrangler({ run, nodePath: '/node', wranglerBin: BIN, paths: PATHS })

    // #then
    expect(await wrangler.deployWorker()).toBe('https://pancakemaker-api.me.workers.dev')
  })

  it('points to workers.dev onboarding when the deploy fails', async () => {
    // #given
    const { wrangler } = wranglerWith({ code: 1 })
    wrangler.useAccount('acc-9')

    // #then
    await expect(wrangler.deployWorker()).rejects.toThrow(
      'https://dash.cloudflare.com/acc-9/workers/onboarding',
    )
  })

  it('stops when it can’t tell whether a Worker exists', async () => {
    // #given
    const { wrangler } = wranglerWith({ code: 1, stderr: 'Authentication error [code: 10000]' })

    // #then
    await expect(wrangler.workerExists('pancakemaker-api')).rejects.toThrow('Couldn’t check')
  })
})

describe('resolveWranglerBin', () => {
  const root = fileURLToPath(new URL('../../..', import.meta.url))

  // Setup runs it for the Worker, and the deploy workflow from the web app's folder too.
  it.each(['workers/api', 'apps/web'])('finds the installed wrangler from %s', (folder) => {
    // #given / #when
    const bin = resolveWranglerBin(join(root, folder))

    // #then
    expect(existsSync(bin)).toBe(true)
  })

  it('says what to do when wrangler isn’t installed', () => {
    // #given / #when / #then
    expect(() => resolveWranglerBin(tmpdir())).toThrow('Run npm install first')
  })
})
