import { describe, it, expect } from 'vitest'
import { readCompatibilityDate, renderWorkerConfig, type WorkerConfigInput } from './config.js'

const INPUT: WorkerConfigInput = {
  workerName: 'pancakemaker-api',
  databaseName: 'pancakemaker',
  databaseId: 'uuid-1',
  appUrl: 'https://pancakemaker-abc.pages.dev',
  emailEnabled: false,
}

function parseConfig(text: string): unknown {
  return JSON.parse(text.slice(text.indexOf('\n') + 1))
}

describe('readCompatibilityDate', () => {
  it('reads the date from wrangler.toml', () => {
    // #given
    const toml =
      'name = "pancakemaker-api"\nmain = "src/worker.ts"\ncompatibility_date = "2025-02-01"\n'

    // #then
    expect(readCompatibilityDate(toml)).toBe('2025-02-01')
  })

  it('explains when the date is missing', () => {
    expect(() => readCompatibilityDate('name = "x"\n')).toThrow('compatibility_date')
  })
})

describe('renderWorkerConfig', () => {
  it('writes a Worker config for workers.dev with the database binding', () => {
    expect(parseConfig(renderWorkerConfig(INPUT, '2025-02-01'))).toEqual({
      name: 'pancakemaker-api',
      main: 'src/worker.ts',
      compatibility_date: '2025-02-01',
      compatibility_flags: [
        'nodejs_compat',
        'global_fetch_strictly_public',
        'enhanced_error_serialization',
      ],
      workers_dev: true,
      vars: { ENVIRONMENT: 'production', APP_URL: 'https://pancakemaker-abc.pages.dev' },
      d1_databases: [
        {
          binding: 'DB',
          database_name: 'pancakemaker',
          database_id: 'uuid-1',
          migrations_dir: 'migrations',
        },
      ],
      ratelimits: [
        {
          name: 'SIGN_IN_LIMITER',
          namespace_id: '20261222',
          simple: { limit: 20, period: 60 },
        },
      ],
    })
  })

  it('adds the sender only when email is on', () => {
    // #given
    const input = { ...INPUT, emailEnabled: true, emailFrom: 'Ledger <signin@example.org>' }

    // #when
    const config = parseConfig(renderWorkerConfig(input, '2025-02-01')) as {
      vars: Record<string, string>
    }

    // #then
    expect(config.vars.EMAIL_FROM).toBe('Ledger <signin@example.org>')
  })

  it('adds storage, the daily cleanup and limits when receipts are on', () => {
    // #given
    const input = { ...INPUT, receiptsBucket: 'my-receipts', scansPerMonth: 50 }

    // #then
    expect(parseConfig(renderWorkerConfig(input, '2025-02-01'))).toMatchObject({
      r2_buckets: [{ binding: 'RECEIPTS', bucket_name: 'my-receipts' }],
      triggers: { crons: ['17 3 * * *'] },
      vars: { RECEIPT_SCANS_PER_USER_MONTH: '50' },
    })
  })
})
