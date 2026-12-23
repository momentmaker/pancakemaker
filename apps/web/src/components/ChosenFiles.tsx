import { useId, type ReactNode } from 'react'
import { useFocusItem } from '../hooks/useFocusItem'
import type { ChosenFile } from '../lib/receipt-queue'
import type { ExpectedReceipt } from '../sync/ai-api'
import { Button } from './Button'
import { ExpenseName } from './ExpectedReceiptRow'
import { TakeOffButton } from './TakeOffButton'
import { UnpairedFile, type ExpenseChoice } from './UnpairedFile'

const LIST = 'mt-2 divide-y divide-border-dim border-y border-border-dim'

interface SectionProps {
  title: string
  action: ReactNode
  children: ReactNode
}

function Section({ title, action, children }: SectionProps): ReactNode {
  return (
    <section className="mt-6">
      <div className="flex min-h-11 flex-wrap items-center justify-between gap-x-3">
        <h2 className="text-sm font-semibold text-text-primary">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  )
}

interface UnpairedFilesProps {
  files: ChosenFile[]
  pdfUrls: ReadonlyMap<number, string>
  choices: ExpenseChoice[]
  canLeave: boolean
  onChoose: (key: number, receipt: ExpectedReceipt) => void
  onLeave: (keys: number[]) => void
  onTakeOff: (key: number) => void
}

export function UnpairedFiles({
  files,
  pdfUrls,
  choices,
  canLeave,
  onChoose,
  onLeave,
  onTakeOff,
}: UnpairedFilesProps): ReactNode {
  const { list, focusItem } = useFocusItem(files.length, 'first')
  if (files.length === 0) return null
  const title = choices.length > 0 ? 'Choose the expense for each file' : 'Files without an expense'
  return (
    <Section
      title={title}
      action={
        canLeave &&
        files.length > 1 && (
          <Button
            variant="secondary"
            className="min-h-11"
            onClick={() => onLeave(files.map(({ key }) => key))}
          >
            Leave all in Receipts to review
          </Button>
        )
      }
    >
      <ul ref={list} aria-label={title} className={LIST}>
        {files.map(({ key, file, problem }, index) => (
          <UnpairedFile
            key={key}
            file={file}
            pdfUrl={pdfUrls.get(key)}
            problem={problem}
            choices={choices}
            canLeave={canLeave}
            onChoose={(receipt) => {
              focusItem(index)
              onChoose(key, receipt)
            }}
            onLeave={() => {
              focusItem(index)
              onLeave([key])
            }}
            onTakeOff={() => {
              focusItem(index)
              onTakeOff(key)
            }}
          />
        ))}
      </ul>
    </Section>
  )
}

interface FailedFileProps {
  item: ChosenFile
  onRetry: () => void
  onTakeOff: () => void
}

function FailedFile({ item, onRetry, onTakeOff }: FailedFileProps): ReactNode {
  const nameId = useId()
  const { file, destination, problem } = item
  return (
    <li
      tabIndex={-1}
      aria-labelledby={nameId}
      className="flex flex-wrap items-start justify-between gap-3 py-3 [overflow-wrap:anywhere] focus-visible:outline-neon-cyan"
    >
      <div className="min-w-48 flex-1">
        <p id={nameId} className="text-sm text-text-primary">
          <bdi>{file.name}</bdi>
        </p>
        <p className="mt-1 text-xs text-red-400">{problem}</p>
        <p className="mt-1 text-xs text-text-secondary">
          For{' '}
          {destination && destination !== 'tray' ? (
            <ExpenseName expense={destination.expense} />
          ) : (
            'Receipts to review'
          )}
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          variant="secondary"
          className="min-h-11"
          aria-describedby={nameId}
          onClick={onRetry}
        >
          Try again
        </Button>
        <TakeOffButton fileName={file.name} onTakeOff={onTakeOff} />
      </div>
    </li>
  )
}

interface FailedFilesProps {
  files: ChosenFile[]
  onRetry: (keys: number[]) => void
  onTakeOff: (key: number) => void
}

export function FailedFiles({ files, onRetry, onTakeOff }: FailedFilesProps): ReactNode {
  const { list, focusItem } = useFocusItem(files.length, 'first')
  if (files.length === 0) return null
  return (
    <Section
      title="Not added"
      action={
        files.length > 1 && (
          <Button
            variant="secondary"
            className="min-h-11"
            onClick={() => onRetry(files.map(({ key }) => key))}
          >
            Try all again
          </Button>
        )
      }
    >
      <ul ref={list} aria-label="Not added" className={LIST}>
        {files.map((item, index) => (
          <FailedFile
            key={item.key}
            item={item}
            onRetry={() => {
              focusItem(index)
              onRetry([item.key])
            }}
            onTakeOff={() => {
              focusItem(index)
              onTakeOff(item.key)
            }}
          />
        ))}
      </ul>
    </Section>
  )
}
