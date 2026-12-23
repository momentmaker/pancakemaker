import type { ReactNode } from 'react'
import { formatAmount, formatDate } from '../lib/ai-values'
import type { ExpectedReceipt } from '../sync/ai-api'

const DETAIL = 'mt-1 text-xs text-text-secondary'

export function ExpenseName({ expense }: Pick<ExpectedReceipt, 'expense'>): ReactNode {
  if (!expense) return 'Deleted expense'
  if (expense.description) return <bdi>{expense.description}</bdi>
  return (
    <>
      No description (<bdi>{expense.category}</bdi>)
    </>
  )
}

function Reading({ receipt }: { receipt: ExpectedReceipt }): ReactNode {
  const { vendor, date, total, currency } = receipt
  if (!vendor && !date && !total) return null
  return (
    <p className={DETAIL}>
      On the receipt: {vendor && <bdi>{vendor}</bdi>}
      {vendor && date && ' · '}
      {date && formatDate(date)}
      {(vendor || date) && total && ' · '}
      {total && formatAmount({ amount: total, currency })}
    </p>
  )
}

function noteOn({ expense }: ExpectedReceipt): string | null {
  if (!expense) return 'It was deleted. Its file goes to Receipts to review.'
  return expense.receipts > 0
    ? 'It has a receipt already. This file is added as another one.'
    : null
}

interface ExpectedReceiptRowProps {
  receipt: ExpectedReceipt
  withReading: boolean
  fileState: string | null
}

export function ExpectedReceiptRow({
  receipt,
  withReading,
  fileState,
}: ExpectedReceiptRowProps): ReactNode {
  const { expense, file_name: fileName } = receipt
  const note = noteOn(receipt)
  return (
    <li className="py-3 [overflow-wrap:anywhere]">
      <div className="flex items-baseline justify-between gap-3">
        <p className="min-w-0 text-sm text-text-primary">
          <ExpenseName expense={expense} />
        </p>
        {expense && (
          <span className="shrink-0 font-mono text-sm text-text-primary">
            {formatAmount(expense)}
          </span>
        )}
      </div>
      <p className={DETAIL}>
        {expense && `${formatDate(expense.date)} · `}File <bdi>{fileName}</bdi>
      </p>
      {withReading && <Reading receipt={receipt} />}
      {note && <p className={DETAIL}>{note}</p>}
      {fileState && <p className="mt-1 text-xs text-neon-cyan">{fileState}</p>}
    </li>
  )
}
