# Two-Device Sync Fixes

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task.

**Goal:** Two devices that change related things before they sync end with the same expenses, and no receipt disappears from view.

**Why now:** The three bugs are in the released app (1.14.0). The server's copy for an AI follows the same rules, so a fix after 1.15.0 would mean remaking every copy.

**Code:** `packages/ledger` holds the rules. `apps/web/src/sync` sends and receives. `workers/api/src/ai` keeps a copy that follows the same rules, and a random test that plays two devices and an AI against each other. That test leaves out the known bugs in `test-known-differences.ts`.

## Global Constraints

- Find the root cause and see it fail in a test before changing anything.
- Every device replays the whole log when it joins. Entries that devices have already applied must give a new device what the old devices have now. So prefer to change what is sent, and say in the report what each changed rule does to old entries.
- Devices still on 1.14.0 stay in use for a while. Whatever a new device sends must be safe for them, and what they send must still work.
- The order in which entries arrive, one page or many, must not change the result.
- No expense and no receipt may be lost silently. If two changes can't both be kept, keep the expense.
- Browser migrations 1 to 8 and D1 migrations 0001 to 0008 never change. Add a browser migration 9 only if a fix can't work without it, and stop to ask first.
- A new log entry must not be sent again and again by devices that answer each other.
- Same style, privacy and commit rules as in `2026-12-22-ai-connection-plan.md`.

### Task 1: Recurring charges changed on two devices

**The bugs:**

1. A series is stopped, or the stop undone, while another device adds or changes its charges. A charge can stay on one device only. Known cause: an edit sends the whole row, and with it the old, empty `recurrence_end_date` (`packages/ledger/src/expense-actions.ts`).
2. A category or panel with charges of a series is deleted while another device adds, changes or moves charges of that series. A charge can count on one device and be missing on the other. Known cause: `placeFor` in `generated-expense.ts` drops a charge whose category is gone and whose first expense is deleted, also when the expenses of that category were moved.

These causes come from reading the code. Confirm them.

**What should happen:**

- A stopped series stays stopped, also when another device edits its first expense or one of its charges without knowing. Charges after its end are gone on every device, and their receipts go to Receipts to review.
- Undoing a stop brings the charges back on every device.
- When expenses were moved out of a deleted category or panel, a charge that another device added or changed goes where they went. When they were deleted, it is gone everywhere.

**Outcome:** Bug 1 is fixed. Bug 2 happens less often but isn't gone: in rare cases a charge that one device adds or changes still shows on one device only, when another deletes a category or panel of its series before they sync. Two fixes were built and taken out. The first made devices disagree more often with ones on 1.14.0. In the second, devices wrote deletes on their own, which could delete a series again after someone restored it from a backup. The random test names what is left as a known difference.

- [ ] **Step 1:** Remove the exclusions for cases 1 and 2 from the random test (`syncAll` around them in `test-random-steps.ts`, `hasSeries`). Run a few thousand seeds, split over processes, and record how many differ. Group the failures by cause.
- [ ] **Step 2:** For each cause, write a small failing test in `apps/web/src/sync/two-device-recurring.test.ts` or `two-device-deletes.test.ts`.
- [ ] **Step 3:** Fix one cause at a time.
- [ ] **Step 4:** At least 5,000 seeds without a difference, with the exclusions gone. All existing two-device tests pass unchanged. Cases 3 and 4 of the known differences stay left out.
- [ ] **Step 5:** Test a device on the old rules next to one on the new ones, as far as the test helpers allow, and a new device that joins on a log made by the old version.

### Task 2: A receipt on an expense that another device deleted

**The bug:** A receipt is added to an expense, or linked to it, while another device that hasn't synced deletes that expense, or the category or panel it is in. The receipt stays attached to something nobody can open.

**What should happen:** The receipt goes to Receipts to review on every device. That includes a file that arrives on the server for an AI's batch. An expense's own receipts still go and come back with it, on Undo too. A receipt of a recurring charge that a device simply hasn't generated yet stays where it is.

**Outcome:** Every device works out from its own rows that a receipt whose expense is gone belongs in Receipts to review, and sends nothing. The receipt is back on its expense when the expense comes back. Receipts lost in 1.14.0 show after the update. Still open: a receipt that someone moves from review to another expense is deleted when a device that hadn't synced deletes the first expense too.

- [ ] **Step 1:** Write failing two-device tests: deleted expense; expense deleted with its category and with its panel; a charge of a series; both orders of syncing; Undo of the delete afterwards; the receipt was there before the delete (goes with it, as today); the same entries on one page and on many.
- [ ] **Step 2:** Fix it in one place that every device runs after applying entries. Two devices that both notice must end the same.
- [ ] **Step 3:** Add receipts on expenses to the random test's steps if they aren't there, with the check that no live receipt points at an expense that is gone. Run at least 5,000 seeds.
- [ ] **Step 4:** Receipts already lost this way in the released app: they come back to Receipts to review after the update, if that is safe.

### Task 3: Review and release preparation

- [ ] Review of the whole branch by a fresh reviewer, all tests, build and Prettier.
- [ ] Ask the user before pushing and opening the pull request.
- [ ] Test deploy of `main` with the fixes to the user's Cloudflare account under a throwaway name, then delete it if everything is good. The user approved both on December 23, 2026.
