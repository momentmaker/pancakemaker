import type { ReactNode } from 'react'
import { useFocusNextFile } from '../hooks/useFocusNextFile'
import type { ChosenFile } from '../lib/receipt-queue'
import type { ExpectedReceipt } from '../sync/ai-api'
import { Button } from './Button'
import { FailedFile } from './FailedFile'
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
  choices: ExpenseChoice[]
  canLeave: boolean
  onChoose: (key: number, receipt: ExpectedReceipt) => void
  onLeave: (keys: number[]) => void
}

export function UnpairedFiles({
  files,
  choices,
  canLeave,
  onChoose,
  onLeave,
}: UnpairedFilesProps): ReactNode {
  const { list, focusAfter } = useFocusNextFile(files.length)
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
            problem={problem}
            choices={choices}
            canLeave={canLeave}
            onChoose={(receipt) => {
              focusAfter(index)
              onChoose(key, receipt)
            }}
            onLeave={() => {
              focusAfter(index)
              onLeave([key])
            }}
          />
        ))}
      </ul>
    </Section>
  )
}

interface FailedFilesProps {
  files: ChosenFile[]
  onRetry: (keys: number[]) => void
}

export function FailedFiles({ files, onRetry }: FailedFilesProps): ReactNode {
  const { list, focusAfter } = useFocusNextFile(files.length)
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
              focusAfter(index)
              onRetry([item.key])
            }}
          />
        ))}
      </ul>
    </Section>
  )
}
