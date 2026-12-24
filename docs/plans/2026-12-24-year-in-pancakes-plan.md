# Year in Pancakes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** A short, playful look back at a year, with pictures that are safe to share.

**Architecture:** A plain function turns the expenses of a year into cards. Another turns a card into lines of text, with or without amounts and names. One drawing puts a card on a canvas, for the page and for the picture. The page moves between cards and shares them.

**Tech Stack:** React 19, TypeScript, Vitest, Canvas 2D, Web Share. No new dependency.

**Spec:** `2026-12-24-year-in-pancakes-design.md`

## Global Constraints

- Branch `feat/pancake-cards` from `main`. Work in the main tree.
- No server changes and no migration.
- The repo is public: only invented names and amounts in tests, docs and commits.
- Every test is written first and seen to fail. Each task ends with a commit that builds and passes.
- The hidden version never holds an amount or the name of an expense, also not in its file name or in its text for a screen reader.
- Text is drawn as text. Nothing a person wrote is read as markup.

## Review Focus

1. **A name in the hidden version.** Every card has to go through the same check, also ones added later. Pinned in Task 2.
2. **Very long names, emoji and right-to-left text.** They must stay inside the card. Pinned in Task 3.
3. **Sharing on an iPhone.** The menu only opens right after a press, so the picture has to be ready. Pinned in Task 5.
4. **The running year on December 24,** and a year that only one person logged from June on. Neither may claim more than it knows. Pinned in Task 1.
5. **Switching a card quickly.** An older picture must never replace a newer preview. Pinned in Task 5.

## Files

| File                                          | Does                                                    |
| --------------------------------------------- | ------------------------------------------------------- |
| `apps/web/src/lib/year-story/cards.ts`        | From expenses to cards                                  |
| `apps/web/src/lib/year-story/card-text.ts`    | From a card to its lines, open or hidden                |
| `apps/web/src/lib/year-story/draw-card.ts`    | Draws a card on a canvas                                |
| `apps/web/src/lib/wrap-text.ts`               | Breaks text into lines, shared with the recap of a lens |
| `apps/web/src/db/renewals.ts`                 | Adds the running series with their first date           |
| `apps/web/src/hooks/useYearStory.ts`          | Reads a year                                            |
| `apps/web/src/components/StoryCard.tsx`       | One card on the page, with its text for a screen reader |
| `apps/web/src/components/ShareCardDialog.tsx` | Preview, switches, Share or Download                    |
| `apps/web/src/views/YearInPancakes.tsx`       | The page                                                |
| `apps/web/src/components/PancakesCard.tsx`    | The card on the dashboard                               |

---

### Task 1: The cards

**Files:** Create `lib/year-story/cards.ts` and its test. Modify `db/renewals.ts` and its test.

**Produces:**

```ts
export type StoryCard =
  | { kind: 'cover'; year: string; through: string | null; layers: StoryLayer[] }
  | {
      kind: 'flipped'
      count: number
      before: { year: string; count: number } | null
      busiest: { month: string; count: number }
    }
  | { kind: 'stack'; layers: StoryLayer[] }
  | { kind: 'regular'; name: string; count: number }
  | {
      kind: 'biggest'
      name: string
      category: string
      month: string
      amount: number
      currency: string
    }
  | { kind: 'quiet'; days: number; noSpendDays: number }
  | { kind: 'changed'; year: string; risen: StoryChange | null; sunk: StoryChange | null }
  | { kind: 'steady'; count: number; oldest: { name: string; since: string } }
  | { kind: 'summary'; year: string; cards: StoryCard[] }

export function tellYear(input: YearStoryInput): StoryCard[] // empty below 10 expenses

export async function getRunningSeries(
  db: Database,
  routeIds: [string, string],
): Promise<{ name: string; since: string }[]>
```

- [x] Tests, one each: every card with what it says, and every reason to leave one out. Two months or names with the same count give the earlier month and the larger total. The year before only when no route is left out. The running year has the date it goes to. An expense without a rate counts, but is never the biggest.
- [x] Implement, run, commit: `feat: find what to say about a year`.

### Task 2: The words

**Files:** Create `lib/year-story/card-text.ts` and its test.

**Produces:**

```ts
export interface Shown {
  amounts: boolean
  names: boolean
}
export interface CardText {
  title: string
  lines: string[]
}
export function cardText(card: StoryCard, shown: Shown, currency: string): CardText
```

- [x] Tests: each card, open and hidden. "I flipped 312 pancakes" in the picture and "You flipped" on the page. One pancake, one day and one charge in the singular.
- [x] One test over all cards with the name `SECRET-NAME` and amounts of `987654`: with both off, neither is in any text.
- [x] Implement, run, commit: `feat: tell a year in pancakes`.

### Task 3: The drawing

**Files:** Create `lib/wrap-text.ts` and `lib/year-story/draw-card.ts` with tests. Modify `lib/lens-recap.ts`.

- [x] Move the line breaking of the lens recap to `wrapText`, unchanged for the recap. Tests: long words, emoji that belong together, and a last line that ends in "…".
- [x] Draw on 1080 × 1920: a dark background, the title, the lines and the pancakes. The stack takes the colors of the categories, with 5 layers at most and the thickness by share. A small "pancakemaker.com" at the bottom.
- [x] Tests with a recorded canvas: all text stays inside the margins, also with a name of 500 characters, and nothing that `cardText` leaves out is drawn.
- [x] Implement, run, commit: `feat: draw the cards of a year`.

### Task 4: The page

**Files:** Create `hooks/useYearStory.ts`, `components/StoryCard.tsx`, `views/YearInPancakes.tsx` and tests. Modify `App.tsx`, `views/YearView.tsx`.

- [x] Tests: Next, Back, arrow keys and dots. The first and last card have no Back and no Next. The text for a screen reader has the place. Close goes back to the Yearly review with the same scope. Too few expenses, a year that isn't one, and a failed load.
- [x] Cards sit side by side and snap when swiped. With reduced motion they change at once.
- [x] Implement, run, commit: `feat: swipe through a year in pancakes`.

### Task 5: Sharing

**Files:** Create `components/ShareCardDialog.tsx` and its test.

- [x] Tests: both switches start off, and change the preview. Share gets a PNG with a neutral file name, and nothing else. It stays disabled until the picture is ready. A canceled menu is no error. Without a menu for pictures it's Download. After two quick changes, the last one wins.
- [x] Implement, run, commit: `feat: share a card without amounts or names`.

### Task 6: The way there

**Files:** Create `components/PancakesCard.tsx` and its test. Modify `lib/year-notes.ts`, `lib/closing-year.ts`, `views/Dashboard.tsx`, the command palette and tests.

- [x] Tests: December 15 to January 31 with the right year, at least 10 expenses, Hide, and neither card nor link in the demo.
- [x] Implement, run, commit: `feat: lead to the year in pancakes`.

### Task 7: Docs and checks

- [x] `README.md`, `apps/web/public/ai-guide.md` and `CHANGELOG.md`.
- [x] All suites, types and Prettier.
- [x] A real browser: 375 px and desktop, a year of 400 expenses, a look at every card and every picture, open and hidden, with long names.
- [x] `/code-review`, and fixes in one pass.
- [ ] Ask before pushing, merging and releasing 1.21.0. Then the owner tries the share menu on their iPhone.
