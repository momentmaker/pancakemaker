import { describe, expect, it } from 'vitest'
import type { Database } from '@pancakemaker/ledger/interface'
import { runMigrations } from '@pancakemaker/ledger/migrations'
import { EXPENSE_REVIEW_JOIN } from '@pancakemaker/ledger/queries'
import { createTestDatabase } from '@pancakemaker/ledger/test-db'
import { getRunningSeries, getYearPriceChanges } from '../db/renewals.js'
import { getYearExpenses } from '../db/year.js'
import { yearToClose } from '../lib/closing-year.js'
import { yearDateAtCutoff } from '../lib/year.js'
import { tellYear, type StoryCard } from '../lib/year-story/cards.js'
import { PERSONA_LIST } from './demo-personas.js'
import { seedDemoData } from './demo-seed.js'

const [chaosGoblin] = PERSONA_LIST

async function demoOn(today: string, persona = chaosGoblin) {
  const db = createTestDatabase()
  await runMigrations(db)
  const { personalRouteId, businessRouteId } = await seedDemoData(db, persona, today)
  return { db, routes: [personalRouteId, businessRouteId] as [string, string] }
}

async function lookBack(
  { db, routes }: Awaited<ReturnType<typeof demoOn>>,
  today: string,
): Promise<StoryCard[]> {
  const year = yearToClose(today)
  const before = String(Number(year) - 1)
  const through = year === today.slice(0, 4) ? today : null
  const expensesOf = (of: string) =>
    getYearExpenses(db, ...routes, of, yearDateAtCutoff(of, through ?? `${year}-12-31`))
  return tellYear({
    year,
    through,
    expenses: await expensesOf(year),
    before: { year: before, expenses: await expensesOf(before) },
    series: await getRunningSeries(db, routes),
    convert: (amount) => amount,
    canConvert: () => true,
  })
}

const everything = (db: Database): Promise<unknown[]> =>
  db.query('SELECT description, date, amount FROM expenses ORDER BY date, description, amount')

describe.each(PERSONA_LIST.map((persona) => [persona.name, persona] as const))(
  'the demo of %s',
  (_name, persona) => {
    it.each(['2026-12-24', '2027-01-05', '2028-02-29', '2027-07-15'])(
      'has every card to look back on %s',
      async (today) => {
        const demo = await demoOn(today, persona)
        expect((await lookBack(demo, today)).map(({ kind }) => kind)).toEqual([
          'cover',
          'flipped',
          'stack',
          'regular',
          'biggest',
          'quiet',
          'changed',
          'steady',
          'summary',
        ])
        const prices = await getYearPriceChanges(demo.db, demo.routes, yearToClose(today))
        expect(prices).toHaveLength(1)
      },
    )
  },
)

describe('the sample expenses', () => {
  it('are the same each time', async () => {
    const [one, other] = [await demoOn('2027-07-15'), await demoOn('2027-07-15')]
    expect(await everything(one.db)).toEqual(await everything(other.db))
  })

  it('go from two years ago up to today', async () => {
    const { db } = await demoOn('2027-01-05')
    const [{ first, last }] = await db.query<{ first: string; last: string }>(
      'SELECT MIN(date) AS first, MAX(date) AS last FROM expenses',
    )
    expect(first.slice(0, 7)).toBe('2025-01')
    expect(last <= '2027-01-05').toBe(true)
  })

  it.each(PERSONA_LIST.filter(({ thisMonth }) => thisMonth.some(({ review }) => review)))(
    'keep all reviews of $name in this month, also on its first day',
    async (persona) => {
      const { db } = await demoOn('2027-07-01', persona)
      const rows = await db.query<{ date: string }>(
        `SELECT e.date FROM expenses e ${EXPENSE_REVIEW_JOIN} WHERE review.buy_again IS NOT NULL`,
      )
      const reviewed = persona.thisMonth.filter(({ review }) => review)
      expect(rows.map(({ date }) => date)).toEqual(reviewed.map(() => '2027-07-01'))
    },
  )
})
