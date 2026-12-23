import { parseArgs } from 'node:util'
import { UsageError } from './errors.js'

export type Command = 'setup' | 'doctor' | 'sign-in-link'

export interface CliOptions {
  email?: string
  yes: boolean
  accountId?: string
  workerName?: string
  databaseName?: string
  pagesProject?: string
  appUrl?: string
  apiUrl?: string
  withEmail: boolean
  emailFrom?: string
  useExisting: boolean
  withReceipts?: boolean
  withScanning?: boolean
  receiptsBucket?: string
  scansPerMonth?: number
  receiptStorageMb?: number
  withAi?: boolean
  withoutAi?: boolean
}

export interface ParsedCli {
  command: Command
  options: CliOptions
  positionals: string[]
}

const COMMANDS: readonly Command[] = ['setup', 'doctor', 'sign-in-link']
const RESOURCE_NAME = /^[a-z0-9][a-z0-9-]{0,57}$/

function parseUrlFlag(value: string | undefined, flag: string): string | undefined {
  if (value === undefined) return undefined
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new UsageError(`${flag} must be a full address like https://money.example.com`)
  }
  if (url.protocol !== 'https:') {
    throw new UsageError(`${flag} must start with https://`)
  }
  return url.origin
}

function parseNameFlag(value: string | undefined, flag: string): string | undefined {
  if (value === undefined) return undefined
  if (!RESOURCE_NAME.test(value)) {
    throw new UsageError(
      `${flag} must use lowercase letters, numbers and dashes, and start with a letter or number.`,
    )
  }
  return value
}

function parseLimitFlag(value: string | undefined, flag: string): number | undefined {
  if (value === undefined) return undefined
  if (!/^[1-9]\d{0,8}$/.test(value)) {
    throw new UsageError(`${flag} must be a whole number above zero.`)
  }
  return Number(value)
}

function readArgs(argv: string[]) {
  try {
    return parseArgs({
      args: argv,
      allowPositionals: true,
      strict: true,
      options: {
        email: { type: 'string' },
        yes: { type: 'boolean', default: false },
        'account-id': { type: 'string' },
        'worker-name': { type: 'string' },
        'database-name': { type: 'string' },
        'pages-project': { type: 'string' },
        'app-url': { type: 'string' },
        'api-url': { type: 'string' },
        'with-email': { type: 'boolean', default: false },
        'email-from': { type: 'string' },
        'use-existing': { type: 'boolean', default: false },
        'with-receipts': { type: 'boolean' },
        'with-scanning': { type: 'boolean' },
        'receipts-bucket': { type: 'string' },
        'scans-per-month': { type: 'string' },
        'receipt-storage-mb': { type: 'string' },
        'with-ai': { type: 'boolean' },
        'without-ai': { type: 'boolean' },
      },
    })
  } catch (error) {
    throw new UsageError(error instanceof Error ? error.message : String(error))
  }
}

export function signInLinkEmail(parsed: ParsedCli): string | undefined {
  return parsed.positionals[0] ?? parsed.options.email
}

export function parseCliArgs(argv: string[]): ParsedCli {
  const { values, positionals } = readArgs(argv)
  const [command, ...rest] = positionals
  if (!COMMANDS.includes(command as Command)) {
    throw new UsageError(`Unknown command "${command ?? ''}". Use one of: ${COMMANDS.join(', ')}.`)
  }
  if (values['with-ai'] && values['without-ai']) {
    throw new UsageError('Use either --with-ai or --without-ai, not both.')
  }

  return {
    command: command as Command,
    positionals: rest,
    options: {
      email: values.email,
      yes: values.yes ?? false,
      accountId: values['account-id'],
      workerName: parseNameFlag(values['worker-name'], '--worker-name'),
      databaseName: parseNameFlag(values['database-name'], '--database-name'),
      pagesProject: parseNameFlag(values['pages-project'], '--pages-project'),
      appUrl: parseUrlFlag(values['app-url'], '--app-url'),
      apiUrl: parseUrlFlag(values['api-url'], '--api-url'),
      withEmail: values['with-email'] ?? false,
      emailFrom: values['email-from'],
      useExisting: values['use-existing'] ?? false,
      withReceipts: values['with-receipts'],
      withScanning: values['with-scanning'],
      receiptsBucket: parseNameFlag(values['receipts-bucket'], '--receipts-bucket'),
      scansPerMonth: parseLimitFlag(values['scans-per-month'], '--scans-per-month'),
      receiptStorageMb: parseLimitFlag(values['receipt-storage-mb'], '--receipt-storage-mb'),
      withAi: values['with-ai'],
      withoutAi: values['without-ai'],
    },
  }
}
