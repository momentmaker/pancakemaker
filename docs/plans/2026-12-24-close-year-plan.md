# Close the Year Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** One page per year that shows what is left before taxes, lets a person settle it there, and ends with the Tax Pack.

**Architecture:** `getTaxExpenses` already reads the right expenses with their receipts and tags. A plain function sorts them into open points. The page shows those and uses the existing editor, tags, Undo and Tax Pack. Two tags hold the answers, so they sync without a migration.

**Tech Stack:** React 19, TypeScript, Vitest. No new dependency.

**Spec:** `2026-12-24-close-year-design.md`

## Global Constraints

- Branch `feat/close-year` from `main`. Work in the main tree.
- No server changes and no migration.
- The repo is public: only invented names and amounts in tests, docs and commits.
- Every test is written first and seen to fail. Each task ends with a commit that builds and passes.
- The page never says what tax rules need.
- Every action that changes an expense has Undo.

## Review Focus

1. **Three equal expenses within a few days.** Each open pair is shown once, and one answer never hides another pair. Pinned in Task 1.
2. **A duplicate in a recurring series.** Deleting the first charge would stop the series, so the page opens the editor instead of deleting it. Pinned in Task 4.
3. **A receipt that is still uploading.** Its expense must not be listed as missing one. Pinned in Task 3.
4. **New Year's Eve in another time zone.** The card and "the year isn't over" go by the date of the device. Pinned in Tasks 3 and 6.
5. **A pack that is made and not saved,** or for another range. Neither may count as the pack of the year. Pinned in Task 5.

## Files

| File                                         | Does                                                          |
| -------------------------------------------- | ------------------------------------------------------------- |
| `packages/ledger/src/tax-expenses.ts`        | Adds the ID, the category ID and the first charge to each row |
| `apps/web/src/lib/year-check.ts`             | From the expenses of a year to its open points                |
| `apps/web/src/lib/tax-pack/contents.ts`      | The note `No receipt exists`                                  |
| `apps/web/src/hooks/useYearCheck.ts`         | Reads a year, and again when something changes                |
| `apps/web/src/components/CloseYearSteps.tsx` | The steps with their actions                                  |
| `apps/web/src/lib/made-packs.ts`             | Remembers the last pack of a year on this device              |
| `apps/web/src/views/CloseYear.tsx`           | The page                                                      |
| `apps/web/src/components/CloseYearCard.tsx`  | The card on the dashboard                                     |

---

### Task 1: What is left of a year

**Files:** Create `apps/web/src/lib/year-check.ts` and its test. Modify `packages/ledger/src/tax-expenses.ts` and its test.

**Produces:**

```ts
export const NO_RECEIPT_TAG = 'no-receipt'
export const NOT_DUPLICATE_TAG = 'not-duplicate'

export interface YearCheck {
  withoutReceipt: TaxExpense[] // largest first
  duplicates: { earlier: TaxExpense; later: TaxExpense }[]
  unnamed: TaxExpense[]
  withoutRate: TaxExpense[]
}

export function checkYear(
  expenses: TaxExpense[],
  rates: { convert: Convert; canConvert: (currency: string) => boolean },
): YearCheck
```

- [ ] `TaxExpense` gets `id`, `category_id` and `source_expense_id`. The files of the Tax Pack stay byte for byte the same.
- [ ] Tests for receipts: one without a receipt is listed. With the tag, in any capitals, it isn't. Order by converted amount, and a currency without a rate comes last.
- [ ] Tests for duplicates: 5 days apart yes, 6 days no. Another currency no. Both with a receipt no, one with yes. The tag on the later one settles the pair, on the earlier one it doesn't. Three equal ones give the pairs next to each other. Two charges of the same series are never a pair.
- [ ] Tests for names: empty and blank.
- [ ] Implement, run, commit: `feat: find what is left to do for a year`.

### Task 2: No receipt exists

**Files:** Modify `lib/tax-pack/contents.ts`, `summary-html.ts`, `readme.ts` and their tests.

- [ ] Tests: the note, its own list in the summary, the sentence in the README, and `counts.withoutReceipt` without it. An expense with the tag and a receipt has no note.
- [ ] Implement, run, commit: `feat: tell a missing receipt from one that doesn't exist`.

### Task 3: The page and its first steps

**Files:** Create `hooks/useYearCheck.ts`, `components/CloseYearSteps.tsx`, `views/CloseYear.tsx` and tests. Modify `App.tsx`.

- [ ] Page tests: a year that isn't one, or is in the future, goes to the running year. Without expenses there is one sentence. While the year runs, it says so with the number of charges to come.
- [ ] Step tests: the count or the check mark, open only with something left. Missing receipts show ten and a button for all. **There is none** tags the expense, moves focus to the next one and offers Undo. A receipt that waits for its upload counts as one. Pressing an expense opens the editor.
- [ ] Without a server that stores receipts, or signed out, one sentence replaces steps 1 and 2.
- [ ] Implement, run, commit: `feat: show what is left before a year is closed`.

### Task 4: Duplicates

**Files:** Modify `components/CloseYearSteps.tsx` and its test.

- [ ] Tests: both expenses with date, name, category and whether they have a receipt. **Delete** names the one it deletes for a screen reader, removes it with its receipts and offers Undo. For the first charge of a running series it opens the editor. **Keep both** tags the later one.
- [ ] A two-device test: an answer on one device settles the pair on the other.
- [ ] Implement, run, commit: `feat: find expenses that were entered twice`.

### Task 5: The pack

**Files:** Create `lib/made-packs.ts` and its test. Modify `views/CloseYear.tsx`, `components/TaxPackStatus.tsx`, `hooks/useTaxPack.ts` and tests.

**Produces:**

```ts
export interface MadePack {
  madeOn: string
  /** What went into it, to see what changed since. */
  expenses: Record<string, string>
}
export function rememberPack(userId: string, year: string, expenses: TaxExpense[]): void
export function getMadePack(userId: string, year: string): MadePack | null
export function countChanges(made: MadePack, now: TaxExpense[]): number
```

- [ ] Tests: added, removed and edited expenses count once each, and so do a new receipt and a tag that changes the note. Another year, another person and a full storage are handled. Only **Save** remembers a pack, and only for the whole year.
- [ ] Implement, run, commit: `feat: say when a Tax Pack is out of date`.

### Task 6: The ways to get there

**Files:** Create `components/CloseYearCard.tsx` and its test. Modify `views/Dashboard.tsx`, `views/YearView.tsx`, `components/ExportCard.tsx`, the command palette and tests.

- [ ] Tests for the card: December 14 and April 16 no, December 15 and April 15 yes, with the right year. Not without expenses, not when all is done, not after **Hide**, and back for the next year.
- [ ] Tests for the links. In the demo there is neither the card nor the link.
- [ ] Implement, run, commit: `feat: lead to closing the year`.

### Task 7: Docs and checks

- [ ] `README.md`, `apps/web/public/ai-guide.md` (also how an AI sets both tags) and `CHANGELOG.md`.
- [ ] All suites, types and Prettier.
- [ ] A real browser: 375 px and desktop, 500 expenses with 60 open points, and one real Tax Pack from the page.
- [ ] `/code-review`, and fixes in one pass.
- [ ] Ask before pushing, merging and releasing 1.20.0.
