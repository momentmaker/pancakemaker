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

  describe('with the AI connection', () => {
    const LEDGER = {
      durable_objects: { bindings: [{ name: 'AI_LEDGER', class_name: 'AiLedger' }] },
      migrations: [{ tag: 'v1', new_sqlite_classes: ['AiLedger'] }],
      triggers: { crons: ['17 3 * * *'] },
    }
    const AI = { aiNamespaceId: 'kv-1', apiUrl: 'https://pancakemaker-api.me.workers.dev' }

    function render(input: Partial<WorkerConfigInput>): Record<string, unknown> {
      return parseConfig(renderWorkerConfig({ ...INPUT, ...input }, '2025-02-01')) as Record<
        string,
        unknown
      >
    }

    it('is the same as before when it was never turned on', () => {
      expect(renderWorkerConfig({ ...INPUT, ...AI }, '2025-02-01')).toBe(
        renderWorkerConfig(INPUT, '2025-02-01'),
      )
    })

    it('adds the ledger, the namespace, the address and the daily cleanup when on', () => {
      expect(render({ ...AI, aiConnection: true })).toEqual({
        ...render({}),
        ...LEDGER,
        kv_namespaces: [{ binding: 'OAUTH_KV', id: 'kv-1' }],
        vars: {
          ENVIRONMENT: 'production',
          APP_URL: INPUT.appUrl,
          API_URL: 'https://pancakemaker-api.me.workers.dev',
        },
      })
    })

    it('leaves the address out until it is known', () => {
      expect(render({ ...AI, aiConnection: true, apiUrl: undefined }).vars).toEqual({
        ENVIRONMENT: 'production',
        APP_URL: INPUT.appUrl,
      })
    })

    it('keeps only the ledger and the daily cleanup when turned off', () => {
      expect(render({ ...AI, aiConnection: false })).toEqual({ ...render({}), ...LEDGER })
    })

    it('works next to receipts', () => {
      expect(render({ ...AI, aiConnection: true, receiptsBucket: 'my-receipts' })).toMatchObject({
        ...LEDGER,
        r2_buckets: [{ binding: 'RECEIPTS', bucket_name: 'my-receipts' }],
      })
    })
  })
})
