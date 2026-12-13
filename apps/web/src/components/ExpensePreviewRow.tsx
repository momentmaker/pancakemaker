import { Link } from 'react-router-dom'
import { useRoutePrefix } from '../demo/demo-context'
import { useExpenseEditor } from '../hooks/useExpenseEditor'
import { AmountDisplay } from './AmountDisplay'

interface ExpensePreview {
  id: string
  description: string | null
  category_name: string
  category_color: string
  panel_id: string
  panel_name: string
  date: string
  amount: number
  currency: string
}

export function ExpensePreviewRow({
  expense,
  route,
}: {
  expense: ExpensePreview
  route: 'personal' | 'business'
}) {
  const prefix = useRoutePrefix()
  const openEditor = useExpenseEditor()
  const day = new Date(expense.date + 'T12:00:00').toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
  })
  const style =
    'flex min-h-12 w-full items-center justify-between gap-3 rounded-md px-2 py-2 text-left hover:bg-bg-elevated/60 focus-visible:outline-neon-cyan'
  const details = (
    <>
      <span className="flex min-w-0 items-start gap-2">
        <span
          aria-hidden="true"
          className="mt-1.5 size-2 shrink-0 rounded-full"
          style={{ backgroundColor: expense.category_color }}
        />
        <span className="min-w-0">
          <span className="block wrap-break-word text-sm text-text-primary">
            {expense.description || expense.category_name}
          </span>
          <span className="block wrap-break-word text-xs text-text-secondary">
            {day} · {expense.panel_name}
          </span>
        </span>
      </span>
      <span className="shrink-0">
        <AmountDisplay amount={expense.amount} currency={expense.currency} size="sm" />
      </span>
    </>
  )
  if (openEditor)
    return (
      <button type="button" className={style} onClick={() => openEditor(expense.id)}>
        {details}
      </button>
    )
  return (
    <Link
      className={style}
      to={`${prefix}/${route}/panel/${expense.panel_id}?month=${expense.date.slice(0, 7)}#expense-${expense.id}`}
    >
      {details}
    </Link>
  )
}
