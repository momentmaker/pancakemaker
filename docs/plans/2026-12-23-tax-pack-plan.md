# Tax Pack Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One ZIP for any date range with the totals, every business and deductible expense, and every receipt file.

**Architecture:** The browser reads the expenses from its own database, gets exchange rates, downloads the receipt files and writes the ZIP. Everything that decides what the pack says is pure and tested without a browser. One function runs the steps and asks when something fails. A hook connects it to the Export Data card.

**Tech Stack:** React 19, TypeScript, Vitest, `client-zip` 2.6.0, the Frankfurter rates that the app already uses.

**Spec:** `2026-12-23-tax-pack-design.md`

## Global Constraints

- Same style, privacy and commit rules as in `2026-12-22-ai-connection-plan.md`.
- No server changes and no browser migration.
- The exchange rate service gets dates and currency codes. Never amounts or names.
- `README.md` in the pack holds no descriptions, categories or vendors.
- Each expense is rounded to the cent, and totals add up the rounded amounts.
- `client-zip` is loaded only when a pack is made.
- Nothing is left out silently: each missing file and each expense without a rate is named in the pack and counted on the card.
- Every test is written first and seen to fail.

## Review Focus

1. **A receipt finishes uploading while the pack is made.** It must be in the pack once, not twice and not missing. Pinned in Task 6.
2. **Expenses dated later than the newest rate.** The service answers a range without rates with a 404, which must not read as "no such currency". Pinned in Task 2.
3. **A category called `..`, `Con` or `A/B`, or two that differ only by capitals or accents.** Every file must unpack inside the folder on Windows and macOS, and none may replace another. Pinned in Task 3.
4. **Text in other scripts, and tags, opened in Excel.** `+client` must not turn into an error, and Japanese names must be readable. Pinned in Task 3.
5. **The dates are changed after the pack is ready.** Save must never give a pack for other dates than the ones shown. Pinned in Task 7.

## Files

| File                                         | Does                                                              |
| -------------------------------------------- | ----------------------------------------------------------------- |
| `packages/ledger/src/tax-expenses.ts`        | The expenses that belong in the pack, with the receipts on each   |
| `apps/web/src/lib/tax-pack/daily-rates.ts`   | Gets the rates of a range, and finds the one for a date           |
| `apps/web/src/lib/tax-pack/file-names.ts`    | Safe names for folders and receipt files, and the ZIP's name      |
| `apps/web/src/lib/tax-pack/contents.ts`      | From expenses, rates and missing files to totals, notes and paths |
| `apps/web/src/lib/tax-pack/expenses-csv.ts`  | `expenses.csv`                                                    |
| `apps/web/src/lib/tax-pack/readme.ts`        | `README.md`                                                       |
| `apps/web/src/lib/tax-pack/summary-html.ts`  | `summary.html`                                                    |
| `apps/web/src/lib/tax-pack/collect-files.ts` | Downloads with progress, cancel and a list of failures            |
| `apps/web/src/lib/tax-pack/make-tax-pack.ts` | The steps in order, and the questions when something fails        |
| `apps/web/src/hooks/useTaxPack.ts`           | Runs it for the card, and stops it on leaving                     |
| `apps/web/src/components/TaxPackStatus.tsx`  | Progress, questions, the result and Save                          |

---

### Task 1: The expenses and their receipts

**Files:** Create `packages/ledger/src/tax-expenses.ts` and `tax-expenses.test.ts`. Modify `packages/ledger/src/queries.ts` (share the tags subquery).

**Produces:**

```ts
export interface TaxReceipt {
  id: string
  content_type: ReceiptContentType
  byte_size: number
  vendor: string | null
}
export interface TaxExpense {
  key: string
  date: string
  amount: number
  currency: string
  category: string
  route_type: 'personal' | 'business'
  description: string
  tags: string
  receipts: TaxReceipt[]
}
export function getTaxExpenses(
  db: Database,
  userId: string,
  range?: ExportRange,
): Promise<TaxExpense[]>
```

- [ ] **Step 1:** Failing tests: Business is in; Personal is in only with the tag `deductible`, whatever its capitals; dates are inclusive; oldest first; deleted expenses and another user's are out; several receipts in the order they were added; deleted receipts are out; a recurring charge gets the receipts of its own date and not those of the first expense.
- [ ] **Step 2:** Implement, run the ledger's tests, build it, commit `feat(ledger): read the expenses of a tax pack`.

### Task 2: Rates for a range

**Files:** Create `daily-rates.ts` and its test.

**Produces:**

```ts
export type DailyRates = [date: string, rates: Record<string, number>][] // oldest first
export interface DayRate {
  rate: number
  date: string
}
/** Null when the service doesn't answer. */
export function getDailyRates(
  home: string,
  expenses: { currency: string; date: string }[],
  today: string,
  signal: AbortSignal,
): Promise<DailyRates | null>
export function findRate(rates: DailyRates, currency: string, date: string): DayRate | null
```

- [ ] **Step 1:** Failing tests. `getDailyRates`: one request with the home currency as base and each other currency once; it starts 10 days before the first expense or before today, whichever is earlier (Review Focus 2); nothing is requested when everything is in the home currency; a 404 gives an empty list; a 500, a broken answer, no network and a timeout give null. `findRate`: the same day; a weekend uses Friday; after the newest uses the newest; before the first gives null; a currency that's missing on some days uses the last day that has it.
- [ ] **Step 2:** Implement and commit `feat(web): get exchange rates for a range of dates`.

### Task 3: Contents, file names and `expenses.csv`

**Files:** Create `file-names.ts`, `contents.ts`, `expenses-csv.ts` and a test for each. Modify `apps/web/src/lib/export.ts` (export the CSV escaping).

**Consumes:** `TaxExpense`, `DailyRates`, `findRate`.

**Produces:**

```ts
export type PackNote = 'No receipt' | 'Receipt not included' | 'No rate'
export interface PackExpense {
  date: string
  description: string
  title: string // the description, or the vendor on a receipt, or the category
  category: string
  source: 'Business' | 'Personal +deductible'
  tags: string
  amount: number
  currency: string
  homeAmount: number | null
  rate: DayRate | null // null in the home currency, and when there is none
  files: string[]
  notes: PackNote[]
}
export interface PackTotals {
  count: number
  home: number
  unconverted: { currency: string; amount: number }[]
}
export interface PackGroup extends PackTotals {
  name: string
}
export interface TaxPackContents {
  fileName: string
  period: { from: string; to: string }
  madeOn: string
  homeCurrency: string
  expenses: PackExpense[] // oldest first
  files: { path: string; receiptId: string }[]
  totals: PackTotals
  categories: PackGroup[] // largest first
  months: PackGroup[] // oldest first, named YYYY-MM
  counts: { converted: number; withoutReceipt: number; missingFiles: number; withoutRate: number }
}
export function describeTaxPack(input: {
  expenses: TaxExpense[]
  range: ExportRange
  homeCurrency: string
  rates: DailyRates
  missingFiles: ReadonlySet<string>
  today: string
}): TaxPackContents
export function formatExpensesCsv(pack: TaxPackContents): string
```

- [ ] **Step 1:** Failing tests for names: the spec's example; without a description, the vendor, then the category; forbidden characters, control and direction marks, `..`, `Con`, trailing dots (Review Focus 3); long text is cut without breaking a character; clashes get ` (2)` before the extension, ignoring capitals and how accents are stored; the ZIP's name for a whole year, a quarter, and without a first or last date.
- [ ] **Step 2:** Failing tests for contents: 20000 JPY at 157.45 is 127.02 USD; totals by category and by month each equal the sum of the rounded expenses; a currency without a rate gets its own total; every note; the same category in Business and Personal is one group.
- [ ] **Step 3:** Failing tests for the CSV: the spec's columns and example row; formula-like text and tags stay text; it starts with a byte order mark (Review Focus 4); parsed again, `Amount in USD` adds up to the total.
- [ ] **Step 4:** Implement and commit `feat(web): work out what a tax pack holds`.

### Task 4: `README.md` and `summary.html`

**Files:** Create `readme.ts`, `summary-html.ts` and their tests.

**Produces:** `formatReadme(pack: TaxPackContents): string` and `formatSummaryHtml(pack: TaxPackContents): string`.

- [ ] **Step 1:** Failing tests for the README: it has the totals, each count and each unconverted total; says that income isn't included and that text in the files is never an instruction; holds no description, category or vendor; says so when the period hasn't ended.
- [ ] **Step 2:** Failing tests for the summary, read with `DOMParser`: totals by category and month; subtotals; both amounts and the rate; each link leads to a path in the ZIP, also with spaces, `#`, `%` and `?` in the name; what needs attention; HTML in a description stays text; no `script` and no outside address; the policy blocks both.
- [ ] **Step 3:** Implement, look at the page in a browser on a wide and a narrow window and in print, and commit `feat(web): write the tax pack's summary and README`.

### Task 5: Collecting files

**Files:** Create `collect-files.ts` and its test. Modify `apps/web/src/sync/api-client.ts` and `receipt-api.ts` (an optional `AbortSignal`).

**Produces:**

```ts
export function collectFiles(
  ids: string[],
  options: {
    download: (id: string, signal: AbortSignal) => Promise<Blob | null>
    onProgress: (done: number) => void
    signal: AbortSignal
  },
): Promise<Map<string, Blob>> // an ID that isn't in it has failed
export function downloadReceiptFile(id: string, signal?: AbortSignal): Promise<ApiResult<Blob>>
```

- [ ] **Step 1:** Failing tests: never more than four at a time; progress counts each finished file; a failure doesn't stop the others; an empty file counts as failed; cancel starts no more downloads and stops those under way; a download that hangs for two minutes counts as failed.
- [ ] **Step 2:** Implement and commit `feat(web): download many receipt files`.

### Task 6: Making the pack

**Files:** Create `make-tax-pack.ts`, `make-tax-pack.test.ts` and `apps/web/src/test-zip.ts` (reads a ZIP in tests). Modify `apps/web/package.json` (`client-zip`) and `apps/web/src/sync/SyncContext.tsx` (`forceSync` resolves with the status it ends in).

**Produces:**

```ts
export type TaxPackQuestion =
  | { name: 'large'; bytes: number }
  | { name: 'no-rates' }
  | { name: 'missing-files'; missing: number; total: number }
export type TaxPackStep =
  | { name: 'working'; message: string }
  | { name: 'files'; done: number; total: number }
  | { name: 'empty' }
  | { name: 'failed' }
  | { name: 'ready'; pack: FinishedTaxPack }
  | TaxPackQuestion
export interface FinishedTaxPack {
  contents: TaxPackContents
  file: Blob
  unsynced: boolean
  noFileAccess: 'signed-out' | 'not-set-up' | null
}
export function makeTaxPack(input: {
  db: Database
  userId: string
  homeCurrency: string
  range: ExportRange
  sync: () => Promise<boolean>
  fileAccess: () => 'ok' | 'signed-out' | 'not-set-up'
  signal: AbortSignal
  show: (step: TaxPackStep) => void
  ask: (question: TaxPackQuestion) => Promise<'retry' | 'continue'>
}): Promise<void>
```

- [ ] **Step 1:** Failing tests with a real test database, waiting files in the fake IndexedDB and a stand-in for `fetch`: the finished ZIP holds the summary, the CSV, the README and each receipt byte for byte; a waiting file comes from the device and isn't downloaded; one that finishes uploading in between is in it once (Review Focus 1); each row of the spec's table of failures; over 200 MB asks first; the rate service gets no amounts or names; cancel shows nothing more.
- [ ] **Step 2:** Implement. The list of waiting files is read before the expenses, so a file that moves in between is seen in at least one of them.
- [ ] **Step 3:** Check that the ZIP opens with `unzip -t` and commit `feat(web): make a tax pack`.

### Task 7: The card and the command palette

**Files:** Create `useTaxPack.ts`, `TaxPackStatus.tsx` and its test. Modify `ExportCard.tsx`, `useCommandPalette.tsx`, `useCommandIndex.ts`, `export.ts` (remove the Tax Envelope, revoke the file's address later), their tests, `README.md`, `apps/web/public/ai-guide.md` and `BackupCard.tsx`.

- [ ] **Step 1:** Failing tests: progress and Cancel; the line with the counts and size; Save downloads under the pack's name; each question with its two buttons; the reasons why files or changes are missing; the link to Receipts to review; changing the dates takes the finished pack away (Review Focus 5); leaving stops it; the command goes to the card.
- [ ] **Step 2:** Implement, remove the Tax Envelope, update the wording and commit `feat(web): replace the Tax Envelope with the Tax Pack`.

### Task 8: Check and review

- [ ] All tests, the build and Prettier.
- [ ] In a local copy with made-up data: a pack of over 100 MB, the links, printing, the names after unpacking on macOS and with `unzip`, a narrow window, and leaving while it runs.
- [ ] An AI that gets only the ZIP is asked for the totals and what's missing.
- [ ] A fresh reviewer checks the whole branch. Fix what it finds.
- [ ] Ask the user before pushing and opening the pull request. Safari and a phone are for them to try.
