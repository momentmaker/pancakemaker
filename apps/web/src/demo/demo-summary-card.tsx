import { useEffect, useState, useMemo } from 'react'
import { Link } from 'react-router-dom'
import { useDatabase } from '../db/DatabaseContext.js'
import { EXPENSE_REVIEW_JOIN } from '@pancakemaker/ledger/queries'
import { useAppState } from '../hooks/useAppState.js'
import { currentMonth, localDateString } from '@pancakemaker/ledger/month'
import { yearToClose } from '../lib/closing-year.js'
import { appAddress, useDemoContext, useRoutePrefix } from './demo-context.js'
import { AmountDisplay } from '../components/AmountDisplay.js'
import { DemoShareButton } from './demo-share.js'

interface SummaryData {
  totalAmount: number
  topExpenses: { description: string; amount: number }[]
  reviewCategory: { id: string; route: 'personal' | 'business' } | null
}

export function DemoSummaryCard() {
  const persona = useDemoContext()
  const prefix = useRoutePrefix()
  const db = useDatabase()
  const { baseCurrency } = useAppState()
  const year = yearToClose(localDateString())
  const [data, setData] = useState<SummaryData | null>(null)

  useEffect(() => {
    async function load() {
      const monthPattern = `${currentMonth()}%`

      const totalRows = await db.query<{ total: number }>(
        `SELECT COALESCE(SUM(amount), 0) as total FROM expenses
         WHERE deleted_at IS NULL AND date LIKE ?`,
        [monthPattern],
      )

      const topExpenses = await db.query<{ description: string; amount: number }>(
        `SELECT description, amount FROM expenses
         WHERE deleted_at IS NULL AND date LIKE ? AND description IS NOT NULL
         ORDER BY amount DESC LIMIT 3`,
        [monthPattern],
      )

      const [reviewCategory] = await db.query<NonNullable<SummaryData['reviewCategory']>>(
        `SELECT c.id, r.type AS route
         FROM expenses e
         JOIN categories c ON c.id = e.category_id
         JOIN routes r ON r.id = c.route_id
         ${EXPENSE_REVIEW_JOIN}
         WHERE e.deleted_at IS NULL AND e.date LIKE ? AND review.buy_again IS NOT NULL
         GROUP BY c.id, r.type
         ORDER BY COUNT(DISTINCT review.buy_again) DESC, COUNT(*) DESC, c.sort_order
         LIMIT 1`,
        [monthPattern],
      )

      setData({
        totalAmount: (totalRows[0]?.total as number) ?? 0,
        topExpenses: topExpenses.map((e) => ({
          description: e.description as string,
          amount: e.amount as number,
        })),
        reviewCategory: reviewCategory ?? null,
      })
    }
    load()
  }, [db])

  const topExpense = useMemo(() => {
    if (!data?.topExpenses.length) return { description: '', amount: 0 }
    return data.topExpenses[0]
  }, [data])

  if (!persona || !data) return null

  return (
    <div className="overflow-hidden rounded-xl border border-border-dim bg-gradient-to-br from-[#0a0a1a] via-[#12121f] to-[#0a0a1a]">
      <div className="p-5">
        <div className="flex items-start justify-between">
          <div className="flex items-center gap-3">
            <span className="text-4xl">{persona.emoji}</span>
            <div>
              <h2 className="font-mono text-xl font-bold text-text-primary">{persona.name}</h2>
              <p className="text-xs italic text-text-muted">"{persona.tagline}"</p>
            </div>
          </div>
          <DemoShareButton topExpense={topExpense.description} topAmount={topExpense.amount} />
        </div>

        <div className="mt-5">
          <p className="font-mono text-xs text-text-muted">This month's damage</p>
          <div className="mt-1">
            <AmountDisplay amount={data.totalAmount} currency={baseCurrency} size="lg" />
          </div>
        </div>

        {data.topExpenses.length > 0 && (
          <div className="mt-5 flex flex-col gap-2">
            {data.topExpenses.map((expense, i) => (
              <div key={i} className="flex items-baseline justify-between gap-3">
                <p className="truncate text-sm text-text-secondary">"{expense.description}"</p>
                <span className="shrink-0 font-mono text-xs text-neon-cyan">
                  ${(expense.amount / 100).toLocaleString()}
                </span>
              </div>
            ))}
          </div>
        )}
        <div className="mt-4 flex flex-wrap gap-2">
          <Link
            to={`${prefix}/year/${year}/pancakes`}
            className="inline-flex min-h-10 items-center gap-2 rounded-md bg-neon-cyan px-3 font-mono text-xs font-semibold text-bg-primary transition-colors hover:bg-neon-cyan/80"
          >
            See {year} in pancakes <span aria-hidden="true">→</span>
          </Link>
          {data.reviewCategory && (
            <Link
              to={`${prefix}/${data.reviewCategory.route}/category/${data.reviewCategory.id}`}
              className="inline-flex min-h-10 items-center gap-2 rounded-md border border-neon-cyan/30 px-3 font-mono text-xs text-neon-cyan transition-colors hover:bg-neon-cyan/10"
            >
              Explore purchase reviews <span aria-hidden="true">→</span>
            </Link>
          )}
        </div>
        <p className="mt-4 text-xs text-text-secondary">
          Only in the app: receipts, also by email, a Tax Pack for your accountant, sync, and your
          own AI.{' '}
          <a href={appAddress()} className="text-neon-cyan underline">
            Try it free
          </a>
        </p>
      </div>

      <div className="border-t border-border-dim bg-[#08080f] px-5 py-3">
        <div className="flex items-center justify-between">
          <span className="font-mono text-[10px] text-text-muted">demo.pancakemaker.com</span>
          <span className="font-mono text-[10px] font-bold text-neon-cyan">pancakemaker</span>
        </div>
      </div>
    </div>
  )
}
