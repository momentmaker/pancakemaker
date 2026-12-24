import type { Database } from '@pancakemaker/ledger/interface'
import { localDateString } from '@pancakemaker/ledger/month'
import type { ExportRange } from '@pancakemaker/ledger/queries'
import { getReceipt } from '@pancakemaker/ledger/receipts'
import { getTaxExpenses, type TaxExpense } from '@pancakemaker/ledger/tax-expenses'
import { downloadReceiptFile } from '../../sync/receipt-api'
import { waitingReceipts, type WaitingReceipt } from '../../sync/waiting-receipts'
import { MEGABYTE } from '../megabytes'
import { collectFiles } from './collect-files'
import { describeTaxPack, type TaxPackContents } from './contents'
import { getDailyRates, type DailyRates } from './daily-rates'
import { formatExpensesCsv } from './expenses-csv'
import { formatReadme } from './readme'
import { formatSummaryHtml } from './summary-html'

const LARGE_BYTES = 200 * MEGABYTE

export type FileAccess = 'ok' | 'signed-out' | 'not-set-up'

export type TaxPackQuestion =
  | { name: 'large'; bytes: number }
  | { name: 'no-rates' }
  | { name: 'missing-files'; missing: number; total: number }

export interface FinishedTaxPack {
  contents: TaxPackContents
  file: Blob
  /** What it was made from. */
  expenses: TaxExpense[]
  unsynced: boolean
  /** Why files on the server aren't in it. */
  noFileAccess: Exclude<FileAccess, 'ok'> | null
}

export type TaxPackStep =
  | { name: 'working'; message: string }
  | { name: 'files'; done: number; total: number }
  | { name: 'empty' }
  | { name: 'failed' }
  | { name: 'ready'; pack: FinishedTaxPack }
  | TaxPackQuestion

export interface TaxPackRun {
  db: Database
  userId: string
  homeCurrency: string
  range: ExportRange
  /** False when changes from other devices may be missing. */
  sync: () => Promise<boolean>
  fileAccess: () => Promise<FileAccess>
  signal: AbortSignal
  show: (step: TaxPackStep) => void
  /** Rejects when cancelled, so that the run ends and lets go of its files. */
  ask: (question: TaxPackQuestion) => Promise<'retry' | 'continue'>
}

async function withoutRow(db: Database, files: WaitingReceipt[]): Promise<WaitingReceipt[]> {
  const rows = await Promise.all(files.map(({ id }) => getReceipt(db, id)))
  return files.filter((_file, index) => rows[index] === null)
}

// Reads the waiting files first. One that finishes uploading in between is then seen both
// here and on its expense, and never in neither place.
async function readExpenses({ db, userId, range }: TaxPackRun): Promise<{
  expenses: TaxExpense[]
  onDevice: Map<string, Blob>
}> {
  const waiting = await waitingReceipts.list(userId)
  const notStored = await withoutRow(db, waiting)
  const expenses = await getTaxExpenses(db, userId, range)
  return {
    expenses: expenses.map((expense) => {
      const added = notStored
        .filter(({ id, expenseKey }) => {
          const isListed = expense.receipts.some((receipt) => receipt.id === id)
          return expenseKey === expense.key && !isListed
        })
        .map(({ id, contentType, bytes }) => ({
          id,
          content_type: contentType,
          byte_size: bytes.byteLength,
          vendor: null,
        }))
      return { ...expense, receipts: [...expense.receipts, ...added] }
    }),
    onDevice: new Map(
      waiting.map(({ id, bytes, contentType }) => [id, new Blob([bytes], { type: contentType })]),
    ),
  }
}

async function getRates(
  { homeCurrency, signal, show, ask }: TaxPackRun,
  expenses: TaxExpense[],
  today: string,
): Promise<DailyRates> {
  for (;;) {
    show({ name: 'working', message: 'Getting exchange rates…' })
    const rates = await getDailyRates(homeCurrency, expenses, today, signal)
    signal.throwIfAborted()
    if (rates) return rates
    if ((await ask({ name: 'no-rates' })) === 'continue') return []
  }
}

/** The files by receipt ID. One that isn't there couldn't be downloaded. */
async function getFiles(
  { signal, show, ask }: TaxPackRun,
  onDevice: Map<string, Blob>,
  toDownload: string[],
  total: number,
): Promise<Map<string, Blob>> {
  const files = new Map(onDevice)
  let missing = toDownload
  while (missing.length > 0) {
    const before = total - missing.length
    show({ name: 'files', done: before, total })
    const downloaded = await collectFiles(missing, {
      download: async (id, timed) => {
        const result = await downloadReceiptFile(id, timed)
        return result.success ? result.data : null
      },
      onProgress: (done) => show({ name: 'files', done: before + done, total }),
      signal,
    })
    signal.throwIfAborted()
    for (const [id, file] of downloaded) files.set(id, file)
    missing = missing.filter((id) => !files.has(id))
    if (missing.length === 0) break
    const answer = await ask({ name: 'missing-files', missing: missing.length, total })
    if (answer === 'continue') break
  }
  return files
}

async function zip(contents: TaxPackContents, files: Map<string, Blob>): Promise<Blob> {
  const { downloadZip } = await import('client-zip')
  const lastModified = new Date()
  return downloadZip([
    { name: 'summary.html', lastModified, input: formatSummaryHtml(contents) },
    { name: 'expenses.csv', lastModified, input: formatExpensesCsv(contents) },
    { name: 'README.md', lastModified, input: formatReadme(contents) },
    ...contents.files.map(({ path, receiptId }) => ({
      name: path,
      lastModified,
      input: files.get(receiptId)!,
    })),
  ]).blob()
}

async function makeInSteps(run: TaxPackRun): Promise<void> {
  const { range, homeCurrency, signal, show, ask } = run
  show({ name: 'working', message: 'Getting your expenses…' })
  const isSynced = await run.sync()
  signal.throwIfAborted()

  const today = localDateString()
  const { expenses, onDevice } = await readExpenses(run)
  signal.throwIfAborted()
  if (expenses.length === 0) {
    show({ name: 'empty' })
    return
  }

  const access = await run.fileAccess()
  signal.throwIfAborted()
  const receipts = expenses.flatMap((expense) => expense.receipts)
  const onServer = receipts.filter(({ id }) => !onDevice.has(id))
  const toGet = access === 'ok' ? receipts : receipts.filter(({ id }) => onDevice.has(id))
  const bytes = toGet.reduce((total, { byte_size: size }) => total + size, 0)
  if (bytes > LARGE_BYTES) await ask({ name: 'large', bytes })

  const rates = await getRates(run, expenses, today)
  const toDownload = access === 'ok' ? onServer.map(({ id }) => id) : []
  const files = await getFiles(run, onDevice, toDownload, toGet.length)

  show({ name: 'working', message: 'Putting it together…' })
  const missingFiles = new Set(receipts.map(({ id }) => id).filter((id) => !files.has(id)))
  const contents = describeTaxPack({ expenses, range, homeCurrency, rates, missingFiles, today })
  const file = await zip(contents, files)
  show({
    name: 'ready',
    pack: {
      contents,
      file,
      expenses,
      unsynced: !isSynced,
      noFileAccess: access !== 'ok' && onServer.length > 0 ? access : null,
    },
  })
}

/** Tells its steps to `show`, ends with 'ready', 'empty' or 'failed', and says nothing more once cancelled. */
export async function makeTaxPack(run: TaxPackRun): Promise<void> {
  const show = (step: TaxPackStep): void => {
    if (!run.signal.aborted) run.show(step)
  }
  try {
    await makeInSteps({ ...run, show })
  } catch (error) {
    if (run.signal.aborted) return
    console.error('Couldn’t make the tax pack', error)
    show({ name: 'failed' })
  }
}
