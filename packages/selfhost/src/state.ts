import { readFile, writeFile } from 'node:fs/promises'
import type { CliOptions } from './args.js'
import { CliError } from './errors.js'

export interface ReceiptSettings {
  receiptsBucket?: string
  receiptScanning?: boolean
  scansPerMonth?: number
  receiptStorageMb?: number
}

export interface AiSettings {
  // false when it was on and got turned off, absent when it was never on.
  aiConnection?: boolean
  aiNamespaceId?: string
}

export interface SelfhostState extends ReceiptSettings, AiSettings {
  version: 1
  accountId: string
  workerName: string
  databaseName: string
  databaseId?: string
  pagesProject: string
  appUrl?: string
  apiUrl?: string
  emailEnabled: boolean
  emailFrom?: string
  setupComplete?: boolean
}

export interface ResourceNames {
  workerName: string
  databaseName: string
  pagesProject: string
}

export const DEFAULT_NAMES: ResourceNames = {
  workerName: 'pancakemaker-api',
  databaseName: 'pancakemaker',
  pagesProject: 'pancakemaker',
}

function invalidState(reason: string): CliError {
  return new CliError(
    `.selfhost.json isn’t valid: ${reason}.`,
    'Fix it, or delete it and run npm run setup again with --use-existing and the same --worker-name, --database-name and --pages-project you used before (and --app-url or --api-url if you use your own domain, --with-receipts or --with-scanning if you use receipts, and --with-ai if you use the AI connection).',
  )
}

function requireString(record: Record<string, unknown>, key: string): string {
  const value = record[key]
  if (typeof value !== 'string' || value === '') {
    throw invalidState(`${key} is missing`)
  }
  return value
}

function optionalString(record: Record<string, unknown>, key: string): string | undefined {
  const value = record[key]
  return typeof value === 'string' && value !== '' ? value : undefined
}

function optionalNumber(record: Record<string, unknown>, key: string): number | undefined {
  const value = record[key]
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined
}

export function parseState(text: string): SelfhostState {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    throw invalidState('it isn’t valid JSON')
  }
  if (typeof raw !== 'object' || raw === null) {
    throw invalidState('it isn’t a JSON object')
  }
  const record = raw as Record<string, unknown>
  if (record.version !== 1) {
    throw invalidState(`version ${String(record.version)} isn’t supported`)
  }
  return {
    version: 1,
    accountId: requireString(record, 'accountId'),
    workerName: requireString(record, 'workerName'),
    databaseName: requireString(record, 'databaseName'),
    databaseId: optionalString(record, 'databaseId'),
    pagesProject: requireString(record, 'pagesProject'),
    appUrl: optionalString(record, 'appUrl'),
    apiUrl: optionalString(record, 'apiUrl'),
    emailEnabled: record.emailEnabled === true,
    emailFrom: optionalString(record, 'emailFrom'),
    receiptsBucket: optionalString(record, 'receiptsBucket'),
    receiptScanning: record.receiptScanning === true ? true : undefined,
    scansPerMonth: optionalNumber(record, 'scansPerMonth'),
    receiptStorageMb: optionalNumber(record, 'receiptStorageMb'),
    aiConnection: typeof record.aiConnection === 'boolean' ? record.aiConnection : undefined,
    aiNamespaceId: optionalString(record, 'aiNamespaceId'),
    ...(record.setupComplete === true ? { setupComplete: true } : {}),
  }
}

export function resolveNames(
  saved: SelfhostState | null,
  options: Pick<CliOptions, 'workerName' | 'databaseName' | 'pagesProject'>,
): ResourceNames {
  return {
    workerName: options.workerName ?? saved?.workerName ?? DEFAULT_NAMES.workerName,
    databaseName: options.databaseName ?? saved?.databaseName ?? DEFAULT_NAMES.databaseName,
    pagesProject: options.pagesProject ?? saved?.pagesProject ?? DEFAULT_NAMES.pagesProject,
  }
}

export async function loadStateFile(path: string): Promise<SelfhostState | null> {
  let text: string
  try {
    text = await readFile(path, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
  return parseState(text)
}

export async function saveStateFile(path: string, state: SelfhostState): Promise<void> {
  await writeFile(path, `${JSON.stringify(state, null, 2)}\n`)
}
