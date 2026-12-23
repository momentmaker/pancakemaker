import { Fragment, useCallback, useEffect, useState, type ReactNode } from 'react'
import { parseAmount } from '@pancakemaker/ledger/amount'
import { formatCurrency } from '@pancakemaker/ledger/format'
import { useFocusOnAdded } from '../hooks/useFocusOnAdded'
import {
  getAiChanges,
  whatToDo,
  type AiCategoryValues,
  type AiChange,
  type AiChangePage,
  type AiExpenseValues,
  type AiReceiptChange,
  type AiReceiptValues,
  type AskAi,
} from '../sync/ai-api'
import { LoadButton } from './LoadButton'

const KIND_LABELS = { added: 'Added', changed: 'Changed', deleted: 'Deleted' } as const
const RECEIPT_LABELS = { added: 'Added', changed: 'Changed', deleted: 'Removed' } as const
const ROUTE_LABELS = { personal: 'Personal', business: 'Business' } as const

function formatDate(date: string): string {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  })
}

interface Money {
  amount: string
  currency: string | null
}

function formatAmount({ amount, currency }: Money): string {
  if (currency === null) return amount
  const isNegative = amount.startsWith('-')
  const cents = parseAmount(isNegative ? amount.slice(1) : amount)
  if (cents === null) return `${amount} ${currency}`
  return formatCurrency(isNegative ? -cents : cents, currency)
}

// Some currencies are shown without decimals, which can hide a small change.
function changedAmount(before: Money, after: Money): Omit<ChangedField, 'name'> {
  const formatted = { before: formatAmount(before), after: formatAmount(after) }
  if (formatted.before !== formatted.after) return formatted
  const exact = ({ amount, currency }: Money): string =>
    currency === null ? amount : `${amount} ${currency}`
  return { before: exact(before), after: exact(after) }
}

const countReceipts = ({ receipts }: AiExpenseValues): string =>
  receipts.length === 1 ? '1 receipt' : `${receipts.length} receipts`

const isSameSet = (a: string[], b: string[]): boolean =>
  a.length === b.length && a.every((value) => b.includes(value))

const NONE = <span className="italic">none</span>

const textOrNone = (text: string | null): ReactNode => (text ? <bdi>{text}</bdi> : NONE)

function Tags({ tags }: { tags: string[] }): ReactNode {
  return tags.map((tag, index) => (
    <span key={tag}>
      {index > 0 && ' '}
      <bdi>+{tag}</bdi>
    </span>
  ))
}

type ExpenseValuesPair = Record<'before' | 'after', AiExpenseValues>

interface ChangedField {
  name: string
  before: ReactNode
  after: ReactNode
}

// Two categories or panels can share a name, which would look as if nothing had changed.
function changedPlace(
  field: 'category' | 'panel',
  before: AiExpenseValues,
  after: AiExpenseValues,
): Omit<ChangedField, 'name'> {
  const movesRoute = before.route !== after.route
  const isAnotherOne = !movesRoute && before[field] === after[field]
  const place = (values: AiExpenseValues): ReactNode => (
    <>
      <bdi>{values[field]}</bdi>
      {movesRoute && ` (${ROUTE_LABELS[values.route]})`}
    </>
  )
  return {
    before: place(before),
    after: (
      <>
        {place(after)}
        {isAnotherOne && ' (a different one)'}
      </>
    ),
  }
}

function changedFields(before: AiExpenseValues, after: AiExpenseValues): ChangedField[] {
  const fields: ChangedField[] = []
  if (!hasSameAmount(before, after)) {
    fields.push({ name: 'Amount', ...changedAmount(before, after) })
  }
  if (before.date !== after.date) {
    fields.push({ name: 'Date', before: formatDate(before.date), after: formatDate(after.date) })
  }
  if (before.description !== after.description) {
    fields.push({
      name: 'Description',
      before: textOrNone(before.description),
      after: textOrNone(after.description),
    })
  }
  if (before.category_id !== after.category_id) {
    fields.push({ name: 'Category', ...changedPlace('category', before, after) })
  }
  if (before.panel_id !== after.panel_id) {
    fields.push({ name: 'Panel', ...changedPlace('panel', before, after) })
  }
  if (!isSameSet(before.tags, after.tags)) {
    const tags = (values: AiExpenseValues): ReactNode =>
      values.tags.length > 0 ? <Tags tags={values.tags} /> : NONE
    fields.push({ name: 'Tags', before: tags(before), after: tags(after) })
  }
  if (!isSameSet(before.receipts, after.receipts)) {
    const receipts = (values: AiExpenseValues): ReactNode =>
      values.receipts.length > 0 ? countReceipts(values) : NONE
    const isSameCount = before.receipts.length === after.receipts.length
    fields.push({
      name: 'Receipts',
      before: receipts(before),
      after: (
        <>
          {receipts(after)}
          {isSameCount && ' (not the same)'}
        </>
      ),
    })
  }
  return fields
}

const hasSameAmount = (before: Money, after: Money): boolean =>
  before.amount === after.amount && before.currency === after.currency

function DetailLine({ details }: { details: ReactNode[] }): ReactNode {
  const shown = details.filter(Boolean)
  if (shown.length === 0) return null
  return (
    <p className="mt-1 text-xs text-text-secondary">
      {shown.map((detail, index) => (
        <Fragment key={index}>
          {index > 0 && ' · '}
          {detail}
        </Fragment>
      ))}
    </p>
  )
}

// Tells expenses with the same name apart. What changed is listed below it.
function UnchangedDetails({ before, after }: ExpenseValuesPair): ReactNode {
  return (
    <DetailLine
      details={[
        before.date === after.date && formatDate(after.date),
        hasSameAmount(before, after) && formatAmount(after),
      ]}
    />
  )
}

function ChangedFields({ fields }: { fields: ChangedField[] }): ReactNode {
  return (
    <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
      {fields.map((field) => (
        <div key={field.name} className="contents">
          <dt className="text-text-secondary">{field.name}</dt>
          <dd className="min-w-0 text-text-secondary">
            <span className="sr-only">from</span> <span>{field.before}</span>{' '}
            <span aria-hidden="true">→</span> <span className="sr-only">to</span>{' '}
            <span className="text-text-primary">{field.after}</span>
          </dd>
        </div>
      ))}
    </dl>
  )
}

function ExpenseDetails({ values }: { values: AiExpenseValues }): ReactNode {
  return (
    <p className="mt-1 text-xs text-text-secondary">
      {formatDate(values.date)} · {ROUTE_LABELS[values.route]} · <bdi>{values.category}</bdi> ·{' '}
      <bdi>{values.panel}</bdi>
      {values.tags.length > 0 && (
        <>
          {' · '}
          <Tags tags={values.tags} />
        </>
      )}
      {values.receipts.length > 0 && ` · ${countReceipts(values)}`}
    </p>
  )
}

function CategoryDetails({ values }: { values: AiCategoryValues }): ReactNode {
  return (
    <p className="mt-1 flex items-center gap-2 text-xs text-text-secondary">
      <span
        aria-hidden="true"
        className="size-2 shrink-0 rounded-full"
        style={{ backgroundColor: values.color }}
      />
      {ROUTE_LABELS[values.route]}
    </p>
  )
}

const totalOf = ({ total, currency }: AiReceiptValues): Money | null =>
  total === null ? null : { amount: total, currency }

const hasSameTotal = (before: AiReceiptValues, after: AiReceiptValues): boolean =>
  before.total === after.total && before.currency === after.currency

const isMoved = (before: AiReceiptValues, after: AiReceiptValues): boolean =>
  before.expense_id !== after.expense_id

const isOnExpense = ({ expense_id: id }: AiReceiptValues): boolean => id !== null

// Says "expense" before a description, which could read like the other two answers.
function receiptPlace(values: AiReceiptValues): ReactNode {
  if (!isOnExpense(values)) return 'Receipts to review'
  if (!values.expense) return 'an expense without a description'
  return (
    <>
      expense <bdi>{values.expense}</bdi>
    </>
  )
}

function changedReceiptPlace(before: AiReceiptValues, after: AiReceiptValues): ChangedField {
  const isAnotherOne = isOnExpense(before) && isOnExpense(after) && before.expense === after.expense
  return {
    name: 'Where',
    before: receiptPlace(before),
    after: (
      <>
        {receiptPlace(after)}
        {isAnotherOne && ' (a different one)'}
      </>
    ),
  }
}

function changedTotal(before: AiReceiptValues, after: AiReceiptValues): ChangedField {
  const [earlier, later] = [totalOf(before), totalOf(after)]
  if (earlier && later) return { name: 'Total', ...changedAmount(earlier, later) }
  if (!earlier && !later) {
    return { name: 'Currency', before: before.currency ?? NONE, after: after.currency ?? NONE }
  }
  return {
    name: 'Total',
    before: earlier ? formatAmount(earlier) : NONE,
    after: later ? formatAmount(later) : NONE,
  }
}

function changedReceiptFields(before: AiReceiptValues, after: AiReceiptValues): ChangedField[] {
  const fields: ChangedField[] = []
  if (isMoved(before, after)) fields.push(changedReceiptPlace(before, after))
  if (before.vendor !== after.vendor) {
    fields.push({
      name: 'Vendor',
      before: textOrNone(before.vendor),
      after: textOrNone(after.vendor),
    })
  }
  if (before.date !== after.date) {
    const date = (values: AiReceiptValues): ReactNode =>
      values.date ? formatDate(values.date) : NONE
    fields.push({ name: 'Date', before: date(before), after: date(after) })
  }
  if (!hasSameTotal(before, after)) fields.push(changedTotal(before, after))
  return fields
}

function ReceiptPlaceDetail({
  values,
  isRemoved = false,
}: {
  values: AiReceiptValues
  isRemoved?: boolean
}): ReactNode {
  const lead = isRemoved ? 'From' : isOnExpense(values) ? 'On' : 'In'
  return (
    <>
      {lead} {receiptPlace(values)}
    </>
  )
}

function ReceiptDetails({ change }: { change: AiReceiptChange }): ReactNode {
  if (change.kind !== 'changed') {
    const values = change.after ?? change.before
    return (
      <DetailLine
        details={[
          values.date && formatDate(values.date),
          <ReceiptPlaceDetail values={values} isRemoved={change.kind === 'deleted'} />,
        ]}
      />
    )
  }
  const { before, after } = change
  const total = totalOf(after)
  return (
    <>
      <DetailLine
        details={[
          before.date === after.date && after.date && formatDate(after.date),
          hasSameTotal(before, after) && total && formatAmount(total),
          !isMoved(before, after) && <ReceiptPlaceDetail values={after} />,
        ]}
      />
      <ChangedFields fields={changedReceiptFields(before, after)} />
    </>
  )
}

function nameOf(change: AiChange): string | null {
  if (change.type === 'category') return change.after.name
  if (change.type === 'receipt') return change.after?.vendor || change.before?.vendor || null
  return change.after?.description || change.before?.description || null
}

function labelOf(change: AiChange): string {
  if (change.type !== 'receipt') return `${KIND_LABELS[change.kind]} ${change.type}`
  if (change.kind === 'changed' && isMoved(change.before, change.after)) return 'Moved receipt'
  return `${RECEIPT_LABELS[change.kind]} receipt`
}

// A change shows its amount among its details instead.
function amountOf(change: AiChange): Money | null {
  if (change.type === 'category' || change.kind === 'changed') return null
  if (change.type === 'receipt') return totalOf(change.after ?? change.before)
  return change.after ?? change.before
}

function ChangeDetails({ change }: { change: AiChange }): ReactNode {
  if (change.type === 'category') return <CategoryDetails values={change.after} />
  if (change.type === 'receipt') return <ReceiptDetails change={change} />
  if (change.kind === 'changed') {
    return (
      <>
        <UnchangedDetails before={change.before} after={change.after} />
        <ChangedFields fields={changedFields(change.before, change.after)} />
      </>
    )
  }
  return <ExpenseDetails values={change.after ?? change.before} />
}

function ChangeRow({
  change,
  isPartOfUndo,
}: {
  change: AiChange
  isPartOfUndo: boolean
}): ReactNode {
  const name = nameOf(change)
  const amount = amountOf(change)
  const outcome = change.undone ? 'Undone' : isPartOfUndo ? 'Kept' : null
  return (
    <li tabIndex={-1} className="py-3 [overflow-wrap:anywhere] focus-visible:outline-neon-cyan">
      <div className="flex items-baseline justify-between gap-3">
        <p className="min-w-0 text-sm text-text-primary">
          <span className="text-text-secondary">{labelOf(change)}</span>
          {name && (
            <>
              {' '}
              <bdi>{name}</bdi>
            </>
          )}
        </p>
        {amount && (
          <span className="shrink-0 font-mono text-sm text-text-primary">
            {formatAmount(amount)}
          </span>
        )}
      </div>
      <ChangeDetails change={change} />
      {outcome && <p className="mt-1 text-xs text-text-primary">{outcome}</p>}
    </li>
  )
}

interface AiBatchChangesProps {
  batchId: string
  ask: AskAi
}

export function AiBatchChanges({ batchId, ask }: AiBatchChangesProps): ReactNode {
  const [loaded, setLoaded] = useState<AiChangePage | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [isGone, setIsGone] = useState(false)
  const { list, focusItem } = useFocusOnAdded(loaded?.changes.length ?? 0)

  const load = useCallback(
    async (cursor?: string): Promise<void> => {
      const result = await ask(() => getAiChanges(batchId, cursor))
      if (!result) return
      if (result.success) {
        setProblem(null)
        setLoaded((current) => ({
          ...result.data,
          changes: [...(cursor && current ? current.changes : []), ...result.data.changes],
        }))
      } else if (result.status === 404) {
        setIsGone(true)
      } else {
        setProblem(`Couldn’t load the changes. ${whatToDo(result)}`)
      }
    },
    [ask, batchId],
  )

  useEffect(() => {
    void load()
  }, [load])

  if (isGone) {
    return (
      <p role="alert" className="mt-3 text-sm text-red-400">
        The server no longer has this batch.
      </p>
    )
  }

  const changes = loaded?.changes ?? []
  const cursor = loaded?.next_cursor

  function loadNext(): Promise<void> {
    focusItem(changes.length)
    return load(cursor ?? undefined)
  }

  if (!loaded) {
    return problem ? (
      <LoadButton problem={problem} onLoad={loadNext}>
        Try again
      </LoadButton>
    ) : (
      <p role="status" className="mt-3 text-sm text-text-secondary">
        Loading changes…
      </p>
    )
  }

  return (
    <>
      <ul
        ref={list}
        aria-label="Changes"
        className="mt-2 divide-y divide-border-dim border-t border-border-dim"
      >
        {changes.map((change, index) => (
          <ChangeRow key={index} change={change} isPartOfUndo={loaded.batch.undone_at !== null} />
        ))}
      </ul>
      {cursor && (
        <LoadButton problem={problem} onLoad={loadNext}>
          Show older changes
        </LoadButton>
      )}
    </>
  )
}
