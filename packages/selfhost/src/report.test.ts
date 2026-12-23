import { describe, it, expect } from 'vitest'
import { CliError, UsageError } from './errors.js'
import { StepError } from './setup.js'
import { formatChecks, formatError, formatSummary } from './report.js'

describe('formatChecks', () => {
  it('shows the fix under a failed check', () => {
    // #when
    const lines = formatChecks([
      { name: 'API is up', ok: true },
      { name: 'Migrations applied', ok: false, fix: 'Run npm run setup' },
    ])

    // #then
    expect(lines.slice(0, 3)).toEqual([
      '✓ API is up',
      '✗ Migrations applied',
      '    Fix: Run npm run setup',
    ])
  })

  it('counts failures', () => {
    expect(formatChecks([{ name: 'API is up', ok: false, fix: 'x' }]).at(-1)).toBe(
      '1 check failed.',
    )
  })
})

describe('formatSummary', () => {
  const result = {
    appUrl: 'https://pancakemaker-abc.pages.dev',
    apiUrl: 'https://pancakemaker-api.me.workers.dev',
    signInLink: {
      email: 'you@example.com',
      url: 'https://pancakemaker-abc.pages.dev/auth/verify?token=t',
      code: '123456',
      expiresAt: '2026-12-16T13:00:00.000Z',
    },
    warnings: [],
    aiConnection: false,
    aiTurnedOff: false,
  }
  const CONNECT_AI = '  • Connect an AI app: on a signed-in device, open Settings → AI connection.'

  it('includes the sign-in link', () => {
    expect(formatSummary(result)).toContain(
      '  https://pancakemaker-abc.pages.dev/auth/verify?token=t',
    )
  })

  it('says how to connect an AI app only when that is on', () => {
    expect(formatSummary({ ...result, aiConnection: true })).toContain(CONNECT_AI)
    expect(formatSummary(result)).not.toContain(CONNECT_AI)
  })

  it('says that connected apps stopped working only after turning the AI connection off', () => {
    const line = '  AI connection: off. Every connected app has stopped working.'
    expect(formatSummary({ ...result, aiTurnedOff: true })).toContain(line)
    expect(formatSummary(result)).not.toContain(line)
  })

  it('explains how to update', () => {
    expect(formatSummary(result)).toContain(
      '  • Update later: git pull && npm install && npm run setup',
    )
  })
})

describe('formatError', () => {
  it('shows the hint under the message', () => {
    expect(formatError(new CliError('wrangler deploy failed.', 'Authentication error'))).toEqual([
      '✗ wrangler deploy failed.',
      '  Authentication error',
    ])
  })

  it('suggests doctor after a failed setup step', () => {
    expect(formatError(new StepError('Worker deploy', new CliError('boom')))).toContain(
      'Run npm run doctor for a checkup.',
    )
  })

  it('doesn’t suggest doctor for a mistyped command', () => {
    expect(formatError(new UsageError('Unknown command "stup".'))).not.toContain(
      'Run npm run doctor for a checkup.',
    )
  })

  it('indents every line of a failed check’s details', () => {
    expect(
      formatChecks([
        { name: 'Migrations applied', ok: false, fix: 'x', detail: 'first\nsecond' },
      ]).slice(1, 3),
    ).toEqual(['    first', '    second'])
  })
})
