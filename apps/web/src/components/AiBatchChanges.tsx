import { useCallback, useEffect, useState, type ReactNode } from 'react'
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
  type AskAi,
} from '../sync/ai-api'
import { LoadButton } from './LoadButton'

const KIND_LABELS = { added: 'Added', changed: 'Changed', deleted: 'Deleted' } as const
const ROUTE_LABELS = { personal: 'Personal', business: 'Business' } as const

function formatDate(date: string): string {
  return new Date(`${date}T00:00:00Z`).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  })
}

function formatAmount({ amount, currency }: AiExpenseValues): string {
  const isNegative = amount.startsWith('-')
  const cents = parseAmount(isNegative ? amount.slice(1) : amount)
  if (cents === null) return `${amount} ${currency}`
  return formatCurrency(isNegative ? -cents : cents, currency)
}

// Some currencies are shown without decimals, which can hide a small change.
function changedAmount(
  before: AiExpenseValues,
  after: AiExpenseValues,
): Omit<ChangedField, 'name'> {
  const formatted = { before: formatAmount(before), after: formatAmount(after) }
  if (formatted.before !== formatted.after) return formatted
  const exact = ({ amount, currency }: AiExpenseValues): string => `${amount} ${currency}`
  return { before: exact(before), after: exact(after) }
}

const countReceipts = ({ receipts }: AiExpenseValues): string =>
  receipts.length === 1 ? '1 receipt' : `${receipts.length} receipts`

const isSameSet = (a: string[], b: string[]): boolean =>
  a.length === b.length && a.every((value) => b.includes(value))

const NONE = <span className="italic">none</span>

function Tags({ tags }: { tags: string[] }): ReactNode {
  return tags.map((tag, index) => (
    <span key={tag}>
      {index > 0 && ' '}
      <bdi>+{tag}</bdi>
    </span>
  ))
}

type BeforeAndAfter = Record<'before' | 'after', AiExpenseValues>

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
    const description = (values: AiExpenseValues): ReactNode =>
      values.description ? <bdi>{values.description}</bdi> : NONE
    fields.push({
      name: 'Description',
      before: description(before),
      after: description(after),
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

const hasSameAmount = (before: AiExpenseValues, after: AiExpenseValues): boolean =>
  before.amount === after.amount && before.currency === after.currency

// Tells expenses with the same name apart. What changed is listed below it.
function UnchangedDetails({ before, after }: BeforeAndAfter): ReactNode {
  const details = [
    before.date === after.date && formatDate(after.date),
    hasSameAmount(before, after) && formatAmount(after),
  ].filter(Boolean)
  if (details.length === 0) return null
  return <p className="mt-1 text-xs text-text-secondary">{details.join(' · ')}</p>
}

function ChangedFields({ before, after }: BeforeAndAfter): ReactNode {
  return (
    <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
      {changedFields(before, after).map((field) => (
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

function nameOf(change: AiChange): string | null {
  if (change.type === 'category') return change.after.name
  return change.after?.description || change.before?.description || null
}

function ChangeDetails({ change }: { change: AiChange }): ReactNode {
  if (change.type === 'category') return <CategoryDetails values={change.after} />
  if (change.kind === 'changed') {
    return (
      <>
        <UnchangedDetails before={change.before} after={change.after} />
        <ChangedFields before={change.before} after={change.after} />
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
  const values =
    change.type === 'expense' && change.kind !== 'changed' && (change.after ?? change.before)
  const outcome = change.undone ? 'Undone' : isPartOfUndo ? 'Kept' : null
  return (
    <li tabIndex={-1} className="py-3 [overflow-wrap:anywhere] focus-visible:outline-neon-cyan">
      <div className="flex items-baseline justify-between gap-3">
        <p className="min-w-0 text-sm text-text-primary">
          <span className="text-text-secondary">
            {KIND_LABELS[change.kind]} {change.type}
          </span>
          {name && (
            <>
              {' '}
              <bdi>{name}</bdi>
            </>
          )}
        </p>
        {values && (
          <span className="shrink-0 font-mono text-sm text-text-primary">
            {formatAmount(values)}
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
