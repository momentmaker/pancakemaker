import { useRef, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { useAppState } from '../hooks/useAppState'
import { useReceipts } from '../hooks/useReceipts'
import type { TaxPackMaker } from '../hooks/useTaxPack'
import { useUnlinkedReceipts, withoutStored } from '../hooks/useUnlinkedReceipts'
import { downloadFile } from '../lib/export'
import { rememberPack } from '../lib/made-packs'
import { MEGABYTE, megabytes } from '../lib/megabytes'
import type { FinishedTaxPack, TaxPackStep } from '../lib/tax-pack/make-tax-pack'
import { Button } from './Button'

const countOf = (count: number, noun: string): string => `${count} ${noun}${count === 1 ? '' : 's'}`

const sizeOf = (bytes: number): string =>
  bytes < MEGABYTE ? 'under 1 MB' : `${megabytes(bytes)} MB`

function whatIsIn({ contents, file }: FinishedTaxPack): string {
  const { withoutReceipt, missingFiles, withoutRate } = contents.counts
  return [
    countOf(contents.totals.count, 'expense'),
    countOf(contents.files.length, 'receipt'),
    withoutReceipt > 0 && `${withoutReceipt} without a receipt`,
    missingFiles > 0 && `${countOf(missingFiles, 'receipt')} not included`,
    withoutRate > 0 && `${withoutRate} not converted`,
    sizeOf(file.size),
  ]
    .filter(Boolean)
    .join(', ')
}

const FILE_ACCESS_NOTES = {
  'signed-out': 'Sign in under Cloud Sync to include the receipts that aren’t on this device.',
  'not-set-up': 'This server doesn’t store receipts, so some files aren’t included.',
}

function ToReviewLink(): ReactNode {
  const receipts = useReceipts()
  const rows = useUnlinkedReceipts()
  if (!receipts) return null
  const waiting = receipts.waiting.filter(({ expenseKey }) => expenseKey === null)
  const count = rows.length + withoutStored(waiting, rows).length
  if (count === 0) return null
  return (
    <p>
      <Link to="/receipts" className="text-neon-cyan hover:underline">
        {countOf(count, 'receipt')} {count === 1 ? 'isn’t' : 'aren’t'} on an expense yet
      </Link>
    </p>
  )
}

function Finished({ pack }: { pack: FinishedTaxPack }): ReactNode {
  return (
    <>
      <p className="text-text-primary">{whatIsIn(pack)}</p>
      {pack.unsynced && <p>Couldn’t sync, so changes from your other devices may be missing.</p>}
      {pack.noFileAccess && <p>{FILE_ACCESS_NOTES[pack.noFileAccess]}</p>}
      <ToReviewLink />
    </>
  )
}

function message(step: TaxPackStep): ReactNode {
  switch (step.name) {
    case 'working':
      return <p>{step.message}</p>
    case 'files':
      return null
    case 'large':
      return (
        <p>
          The receipts are {sizeOf(step.bytes)}. A phone may not manage that. Use a computer, or
          choose a shorter range.
        </p>
      )
    case 'no-rates':
      return <p>Couldn’t get exchange rates. Without them, each currency gets its own total.</p>
    case 'missing-files':
      return (
        <p>
          Couldn’t get {step.missing} of {countOf(step.total, 'receipt')}. Without them, the pack
          says which are missing.
        </p>
      )
    case 'empty':
      return <p>No Business expenses or Personal ones tagged +deductible in these dates.</p>
    case 'failed':
      return <p>Couldn’t make the Tax Pack. Try again.</p>
    case 'ready':
      return <Finished pack={step.pack} />
  }
}

function buttons(
  { step, answer, cancel }: TaxPackMaker,
  save: (pack: FinishedTaxPack) => void,
): ReactNode {
  const cancelButton = (
    <Button variant="ghost" onClick={cancel}>
      Cancel
    </Button>
  )
  switch (step?.name) {
    case 'working':
    case 'files':
      return cancelButton
    case 'large':
      return (
        <>
          <Button variant="secondary" onClick={() => answer('continue')}>
            Continue
          </Button>
          {cancelButton}
        </>
      )
    case 'no-rates':
    case 'missing-files':
      return (
        <>
          <Button variant="secondary" onClick={() => answer('retry')}>
            Try again
          </Button>
          <Button variant="secondary" onClick={() => answer('continue')}>
            {step.name === 'no-rates' ? 'Continue without rates' : 'Continue without them'}
          </Button>
          {cancelButton}
        </>
      )
    case 'ready':
      return <Button onClick={() => save(step.pack)}>Save</Button>
    default:
      return null
  }
}

interface TaxPackStatusProps {
  taxPack: TaxPackMaker
  onSaved?: () => void
}

export function TaxPackStatus({ taxPack, onSaved }: TaxPackStatusProps): ReactNode {
  const { step, answer, cancel } = taxPack
  const { userId } = useAppState()
  const save = ({ file, contents, expenses }: FinishedTaxPack): void => {
    downloadFile(file, contents.fileName, 'application/zip')
    rememberPack(userId, contents.period, expenses)
    onSaved?.()
  }
  const card = useRef<HTMLDivElement>(null)
  // The pressed button goes away, which would leave focus on the body.
  const keepPlace = (): void => card.current?.focus({ preventScroll: true })
  const actions = {
    ...taxPack,
    answer: (choice: Parameters<typeof answer>[0]) => {
      answer(choice)
      keepPlace()
    },
    cancel: () => {
      cancel()
      keepPlace()
    },
  }
  return (
    <div
      ref={card}
      tabIndex={-1}
      className={`focus:outline-none ${step ? 'mt-3 space-y-3 text-xs text-text-secondary' : ''}`}
    >
      <div role="status" className="space-y-1">
        {step && message(step)}
      </div>
      {step?.name === 'files' && (
        <div className="space-y-1">
          <p>
            Getting receipts: {step.done} of {step.total}
          </p>
          <progress
            aria-label="Receipts"
            value={step.done}
            max={step.total}
            className="h-1.5 w-full max-w-xs accent-neon-cyan"
          />
        </div>
      )}
      <div className="flex flex-wrap gap-2">{buttons(actions, save)}</div>
    </div>
  )
}
