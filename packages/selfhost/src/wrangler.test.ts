import { describe, it, expect } from 'vitest'
import { repoPaths } from './paths.js'
import type { CommandRunner, RunOptions, RunResult } from './process.js'
import {
  createWrangler,
  parseD1List,
  parsePagesProjects,
  parseSecretNames,
  parseWhoami,
  parseWorkersDevUrl,
  reportsPendingMigrations,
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

  it('finds the workers.dev address in deploy output', () => {
    // #given
    const stdout =
      'Uploaded pancakemaker-api (2.1 sec)\n  https://pancakemaker-api.me.workers.dev\nCurrent Version ID: 1'

    // #then
    expect(parseWorkersDevUrl(stdout)).toBe('https://pancakemaker-api.me.workers.dev')
  })

  it('returns null when deploy output has no workers.dev address', () => {
    expect(parseWorkersDevUrl('Uploaded pancakemaker-api')).toBeNull()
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
    const { wrangler } = wranglerWith({ code: 1, stderr: 'Worker not found' })

    // #then
    expect(await wrangler.workerExists('pancakemaker-api')).toBe(false)
  })
})
