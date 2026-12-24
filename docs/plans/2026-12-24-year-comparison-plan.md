# Year Comparison Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** The Yearly review shows what changed against any other year and why, which recurring charges cost more, and what the next year already costs.

**Architecture:** Two queries give every expense of both years and the years to choose from. Plain functions turn the rows into names, compared routes, categories and parts. The page picks the years and shows the result in three new components. The recurring sections read the series the way Upcoming does.

**Tech Stack:** React 19, TypeScript, Vitest, the app's own SQLite database. No new dependency.

**Spec:** `2026-12-24-year-comparison-design.md`

## Global Constraints

- Branch `feat/year-comparison`, started from `main` once 1.17.0 is merged. Work in the main tree.
- No server changes and no migration.
- The repo is public: only invented names and amounts in tests, docs and commits.
- Every test is written first and seen to fail. Each task ends with a commit that builds and passes.
- Amounts are whole cents. The parts of a difference add up to it exactly.
- Deleted and hidden charges never count.
- Text on the page says only what the data shows: "Not in 2025", never "New".

## Review Focus

1. **A year with a single large expense in one route.** It must not turn into "−98%". Pinned in Task 2.
2. **February 29.** Comparing up to that date must end on February 28 in a shorter year. Pinned in Task 4.
3. **Two names of one year that fit the same name of the other.** Neither may be merged by guessing. Pinned in Task 1.
4. **A series that ends during the next year, or was stopped.** Only the charges up to its end may count. Pinned in Task 6.
5. **An expense without a description, or one that is only punctuation.** It needs a group and a label of its own. Pinned in Tasks 1 and 3.

## Files

| File                                            | Does                                                         |
| ----------------------------------------------- | ------------------------------------------------------------ |
| `apps/web/src/lib/expense-names.ts`             | Which names of two years are the same                        |
| `apps/web/src/lib/year-comparison.ts`           | Compared routes, and the parts of each category's difference |
| `apps/web/src/db/year.ts`                       | Adds the expenses of a year, and the years that have any     |
| `apps/web/src/db/renewals.ts`                   | Adds price changes and the charges of the next year          |
| `apps/web/src/components/CompareYearPicker.tsx` | "Compared with"                                              |
| `apps/web/src/components/YearChanges.tsx`       | "What changed"                                               |
| `apps/web/src/components/YearRecurring.tsx`     | "Price changes" and "Next year so far"                       |
| `apps/web/src/views/YearView.tsx`               | Chooses the years, loads, and puts the parts together        |

---

### Task 1: Names that are the same

**Files:** Create `apps/web/src/lib/expense-names.ts` and `expense-names.test.ts`.

**Produces:**

```ts
/** Letters and digits only, without accents, capitals and company endings. */
export function nameKey(description: string | null): string

/** For each name of either year, the key of the group it belongs to. */
export function matchNames(earlier: string[], later: string[]): Map<string, string>
```

- [ ] Tests for `nameKey`: `Example Labs, Inc.` and `examplelabs` are the same, as are `Café Nord` and `cafe nord`. `Example Co., Ltd.` loses both endings. A name that is only an ending, such as `Inc`, stays. Japanese names keep their letters. No description and `—` both give `''`.
- [ ] Tests for `matchNames`: `Example Registrar LLC – example.com` joins `example.com`, by either side of the dash. It joins nothing when two names of the other year fit, or when the whole name is already in both years.
- [ ] Implement, run, commit: `feat: tell which expense names of two years are the same`.

### Task 2: Routes that can be compared

**Files:** Create `apps/web/src/lib/year-comparison.ts` and `year-comparison.test.ts`.

**Produces:**

```ts
export interface YearExpense {
  id: string
  date: string
  amount: number
  currency: string
  description: string | null
  category_id: string
  category_name: string
  category_color: string
  route_type: 'personal' | 'business'
}

export interface LeftOutRoute {
  route: 'personal' | 'business'
  year: string // the one with too few months
  months: number
}

export function comparedRoutes(
  expenses: Record<'earlier' | 'later', YearExpense[]>,
  years: Record<'earlier' | 'later', string>,
): { compared: ('personal' | 'business')[]; leftOut: LeftOutRoute[] }
```

- [ ] Tests: 1 month against 12 is left out, in both directions. 6 against 12 and 3 against 4 are compared. A route without expenses in either year is in neither list. One without any in a single year is left out with 0 months.
- [ ] Implement, run, commit: `feat: leave out a route that was hardly logged in one year`.

### Task 3: What changed and why

**Files:** Modify `year-comparison.ts` and its test.

**Produces:**

```ts
export interface NameChange {
  name: string // as in the newest expense; '' without a description
  earlier: { count: number; total: number }
  later: { count: number; total: number }
  difference: number
}

export interface CategoryChange {
  id: string
  name: string
  color: string
  route: 'personal' | 'business'
  earlier: number
  later: number
  difference: number
  parts: { onlyLater: number; onlyEarlier: number; often: number; perTime: number }
  names: NameChange[]
}

export function compareYears(
  earlier: YearExpense[],
  later: YearExpense[],
  convert: (amount: number, currency: string) => number,
): CategoryChange[]
```

- [ ] Tests, one each: only in one year gives `onlyLater` or `onlyEarlier`. Same price and more times gives `often`. Same number of times at another price gives `perTime`. Both at once splits as in the spec. The parts add up for 200 made-up categories with odd cents. Categories and names are sorted by the size of the difference, then by name, and those without a difference are left out. Expenses without a description share one group.
- [ ] Implement. `often` is `Math.round((later.count - earlier.count) * earlier.total / earlier.count)`, and `perTime` is the rest of the difference.
- [ ] Run, commit: `feat: explain what changed between two years`.

### Task 4: The queries and the picker

**Files:** Modify `apps/web/src/db/year.ts`, `year.test.ts`, `views/YearView.tsx`, `YearView.test.tsx`. Create `components/CompareYearPicker.tsx`.

**Produces:**

```ts
export async function getYearExpenses(
  db: Database,
  firstRoute: string,
  secondRoute: string,
  year: string,
  throughDate: string,
): Promise<YearExpense[]>

/** Newest first. */
export async function getExpenseYears(
  db: Database,
  firstRoute: string,
  secondRoute: string,
): Promise<string[]>
```

- [ ] Query tests: both leave out deleted and hidden charges and other routes. The date limit counts.
- [ ] Page tests: starts on the year before. Without expenses there, on the last earlier year with some. `?vs=2023` is used, and ignored when it is the same year, isn't a year or has no expenses. Choosing a year changes the address and keeps month and scope. The running year and a leap day compare up to the same date. The percentage counts only the compared routes and names them. Both notes from the spec show.
- [ ] Implement. The page loads both years' expenses once and works out the totals it now gets from `getYearDailyTotals(previousYear)` from them.
- [ ] Run, commit: `feat: compare a year with any other one`.

### Task 5: The page

**Files:** Create `components/YearChanges.tsx` and `YearChanges.test.tsx`. Modify `views/YearView.tsx`.

- [ ] Tests: a category shows both totals and the difference. Opening it shows the line with the parts, leaving out those that are 0, and the names with times and averages. The first eight show, and "Show all 12" shows the rest and moves focus to the first new one. A category that can't be converted is named. Without any difference there is a sentence instead of an empty card.
- [ ] Tests for the months: the label has both amounts, and the second bar is there only with a comparison.
- [ ] Implement, with `details` as in the Monthly review.
- [ ] Run, commit: `feat: show what changed in the Yearly review`.

### Task 6: Price changes and the next year

**Files:** Modify `apps/web/src/db/renewals.ts` and `renewals.test.ts`. Create `components/YearRecurring.tsx` and `YearRecurring.test.tsx`.

**Produces:**

```ts
export interface YearPriceChange {
  seriesId: string
  name: string
  currency: string
  from: number
  to: number
  since: string
  perYear: number
}

export async function getYearPriceChanges(
  db: Database,
  routeIds: [string, string],
  year: string,
): Promise<YearPriceChange[]>

export interface YearCharges {
  seriesId: string
  name: string
  panelId: string
  routeType: 'personal' | 'business'
  recurrenceType: 'monthly' | 'annual'
  currency: string
  charges: number
  total: number
}

export async function getChargesOfYear(
  db: Database,
  routeIds: [string, string],
  year: string,
): Promise<YearCharges[]>
```

- [ ] Tests for prices: a rise and a drop, monthly and annual. The last price before the year counts, not the first. Two changes in one year show as one, from the first price to the last. A series that started in the year uses its first price. A removed charge doesn't count.
- [ ] Tests for the next year: 12 charges for a monthly series and one for an annual one. Fewer when it ends in that year, none when it ended before. A series that moved to another day has 12 as well. The latest price counts.
- [ ] Page tests: "2027 starts at" only on the page of the running year. The monthly and yearly parts add up to it. Without recurring charges the card says how to add them.
- [ ] Implement, sharing the reading of a series with `getRenewalRadar`.
- [ ] Run, commit: `feat: show price changes and what next year already costs`.

### Task 7: Docs and checks

- [ ] `README.md`, `apps/web/public/ai-guide.md` and `CHANGELOG.md`.
- [ ] All suites, types and Prettier.
- [ ] A real browser: 375 px and desktop, two years with about 1,500 expenses, and offline. The page may not scroll sideways, and it may take no longer to open than today plus 100 ms.
- [ ] `/code-review`, and fixes in one pass.
- [ ] Ask before pushing, merging and releasing 1.18.0.
