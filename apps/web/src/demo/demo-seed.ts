import type { Database } from '@pancakemaker/ledger/interface'
import type { AppState } from '../hooks/useAppState.js'
import {
  createUser,
  createRoute,
  createCategory,
  createPanel,
  createExpense,
  type ExpenseRow,
} from '@pancakemaker/ledger/queries'
import { generateRecurringExpenses } from '@pancakemaker/ledger/recurring-generator'
import { demoExpenses, demoSeries, type DemoSeries } from './demo-history.js'
import type { DemoExpense, DemoPersona } from './demo-personas.js'
import { expenseOccurrenceKey } from '@pancakemaker/ledger/expense-key'
import { applyExpenseReview } from '@pancakemaker/ledger/expense-reviews'
import { localDateString } from '@pancakemaker/ledger/month'

export async function seedDemoData(
  db: Database,
  persona: DemoPersona,
  today = localDateString(),
): Promise<AppState> {
  const user = await createUser(db, `${persona.slug}@demo.pancakemaker.app`)

  const personalRoute = await createRoute(db, user.id, 'personal')
  const businessRoute = await createRoute(db, user.id, 'business')

  const categoryIds: string[] = []
  for (let i = 0; i < persona.categories.length; i++) {
    const cat = persona.categories[i]
    const routeId = cat.routeType === 'personal' ? personalRoute.id : businessRoute.id
    const row = await createCategory(db, routeId, cat.name, cat.color, i)
    categoryIds.push(row.id)
  }

  const panelIds: string[] = []
  const personalPanelCount = { count: 0 }
  const businessPanelCount = { count: 0 }
  for (const panel of persona.panels) {
    const routeId = panel.routeType === 'personal' ? personalRoute.id : businessRoute.id
    const counter = panel.routeType === 'personal' ? personalPanelCount : businessPanelCount
    const row = await createPanel(
      db,
      routeId,
      panel.name,
      panel.currency,
      counter.count,
      panel.recurrenceType,
      panel.isDefault,
    )
    panelIds.push(row.id)
    counter.count++
  }

  const create = (db: Database, expense: DemoExpense, date: string): Promise<ExpenseRow> =>
    createExpense(db, {
      panelId: panelIds[expense.panelIndex],
      categoryId: categoryIds[expense.categoryIndex],
      amount: expense.amount,
      currency: 'USD',
      date,
      description: expense.description,
    })
  const review = async (expense: DemoExpense, row: ExpenseRow): Promise<void> => {
    if (!expense.review) return
    const id = expenseOccurrenceKey(row)
    await applyExpenseReview(db, { ...expense.review, id, updated_at: row.created_at })
  }

  const created: [DemoExpense, ExpenseRow][] = []
  const series: [DemoSeries, ExpenseRow][] = []
  await db.transaction(async (tx) => {
    for (const expense of demoExpenses(persona, today)) {
      created.push([expense, await create(tx, expense, expense.date)])
    }
    for (const charge of demoSeries(persona, today)) {
      series.push([charge, await create(tx, charge, charge.since)])
    }
  })
  await generateRecurringExpenses(db, today)

  for (const [expense, row] of created) await review(expense, row)
  for (const [charge, first] of series) {
    for (const { before, amount } of [...charge.olderPrices].reverse()) {
      await db.execute(
        'UPDATE expenses SET amount = ? WHERE ? IN (id, source_expense_id) AND date < ?',
        [amount, first.id, before],
      )
    }
    const [last] = await db.query<ExpenseRow>(
      'SELECT * FROM expenses WHERE ? IN (id, source_expense_id) ORDER BY date DESC LIMIT 1',
      [first.id],
    )
    await review(charge, last)
  }

  return {
    userId: user.id,
    personalRouteId: personalRoute.id,
    businessRouteId: businessRoute.id,
    baseCurrency: 'USD',
  }
}
