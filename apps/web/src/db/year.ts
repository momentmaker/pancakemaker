import type { Database } from '@pancakemaker/ledger/interface'

export interface DailyTotalRow {
  date: string
  currency: string
  total: number
  count: number
}

export interface YearCategoryTotalRow {
  category_id: string
  name: string
  color: string
  route_type: 'personal' | 'business'
  currency: string
  total: number
}

export interface YearExpensePeak {
  id: string
  panel_id: string
  route_type: 'personal' | 'business'
  category_name: string
  description: string | null
  amount: number
  currency: string
  date: string
}

export async function getYearDailyTotals(
  db: Database,
  personalRouteId: string,
  businessRouteId: string,
  year: string,
  throughDate = `${year}-12-31`,
): Promise<DailyTotalRow[]> {
  return db.query<DailyTotalRow>(
    `SELECT e.date, e.currency, SUM(e.amount) AS total, COUNT(*) AS count
     FROM expenses e
     JOIN panels p ON e.panel_id = p.id
     WHERE p.route_id IN (?, ?) AND e.deleted_at IS NULL AND e.date BETWEEN ? AND ?
     GROUP BY e.date, e.currency
     ORDER BY e.date`,
    [personalRouteId, businessRouteId, `${year}-01-01`, throughDate],
  )
}

export async function getYearCategoryTotals(
  db: Database,
  personalRouteId: string,
  businessRouteId: string,
  year: string,
  throughDate = `${year}-12-31`,
): Promise<YearCategoryTotalRow[]> {
  return db.query<YearCategoryTotalRow>(
    `SELECT c.id AS category_id, c.name, c.color, r.type AS route_type, e.currency,
            SUM(e.amount) AS total
     FROM expenses e
     JOIN panels p ON e.panel_id = p.id
     JOIN categories c ON e.category_id = c.id
     JOIN routes r ON p.route_id = r.id
     WHERE p.route_id IN (?, ?) AND e.deleted_at IS NULL AND e.date BETWEEN ? AND ?
     GROUP BY c.id, e.currency`,
    [personalRouteId, businessRouteId, `${year}-01-01`, throughDate],
  )
}

// Conversion happens on-device after SQLite returns the largest expense in each currency.
export async function getYearExpensePeaks(
  db: Database,
  firstRoute: string,
  secondRoute: string,
  year: string,
  throughDate: string,
): Promise<YearExpensePeak[]> {
  return db.query<YearExpensePeak>(
    `WITH ranked AS (
       SELECT e.id, e.panel_id, r.type AS route_type, c.name AS category_name,
              e.description, e.amount, e.currency, e.date,
              ROW_NUMBER() OVER (PARTITION BY e.currency ORDER BY e.amount DESC, e.date DESC, e.id) AS position
       FROM expenses e
       JOIN panels p ON e.panel_id = p.id
       JOIN categories c ON e.category_id = c.id
       JOIN routes r ON p.route_id = r.id
       WHERE p.route_id IN (?, ?) AND e.deleted_at IS NULL AND e.amount > 0
             AND e.date BETWEEN ? AND ?
     )
     SELECT id, panel_id, route_type, category_name, description, amount, currency, date
     FROM ranked WHERE position = 1`,
    [firstRoute, secondRoute, `${year}-01-01`, throughDate],
  )
}
