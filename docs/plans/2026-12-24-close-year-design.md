# Close the year

Planned as 1.20.0. It leads from a year of expenses to the Tax Pack in `2026-12-23-tax-pack-design.md`.

## Problem

The Tax Pack names what is missing, but only once it's made. A person then has to find each expense, add its receipt and make the pack again. Some receipts will never exist, such as for a bank fee, and those stay on the list for good. Nothing looks for an expense that was entered twice.

The goal is one page that shows what is left to do for a year, lets a person do it there, and ends with the pack.

## Goals

- Every open point of a year on one page, with the action next to it.
- The list can reach zero. What can't be fixed can be settled.
- An answer counts on every device, and a connected AI can give it too.
- A person notices when their accountant has an old pack.

## Not in this part

- **Locking a year.** Expenses of a closed year can still change.
- **Tax advice,** such as from which amount a receipt is needed.
- **Finding charges that should be there but aren't.**
- **A tool of its own for a connected AI.** It can already search for expenses without a receipt, and set tags.

## The page

`/year/2026/close`, opened from the Yearly review of that year, from the Export Data card and from the command palette. It covers the same expenses as the Tax Pack: all of Business, plus Personal ones tagged `+deductible`.

Each step shows how many points are left, or a check mark when there are none. A step with something left is open. The person can do them in any order.

### 1. Receipts to review

How many receipts aren't on an expense yet, with a link to them. Receipts have no year until they are on an expense, so this counts all of them.

### 2. Missing receipts

The expenses without a receipt, by amount in the home currency, largest first. Pressing one opens it in the editor, where a receipt can be added as today. **There is none** next to it settles it, with Undo.

This adds the tag `+no-receipt`. A tag syncs, a connected AI can set it, and taking it off opens the point again. An expense that has the tag and gets a receipt after all counts as one with a receipt.

### 3. Possible duplicates

Two expenses with the same currency and amount within 5 days, when at least one of them has no receipt. Two with a receipt each are two purchases. Both are shown side by side, with their dates, names and categories.

**Delete** on one of them removes it, with Undo. **Keep both** adds the tag `+not-duplicate` to the later one. An expense with that tag is never shown as a duplicate of an earlier one.

### 4. Expenses without a name

The ones without a description. Pressing one opens the editor.

### 5. Tax Pack

The same button, progress and questions as on the Export Data card, for January 1 to December 31. It can be used at any time, also with points left. An amount without an exchange rate is no point of its own: nobody can settle it, and the pack names it with its own total.

After a pack is saved, the page says when: "You made a pack on January 12." When something in it has changed since, it says so: "3 expenses changed since the pack you made on January 12." That is remembered on this device only, and the page says that too.

## Before the year is over

The page says that the year isn't over, and how many recurring charges are still to come.

## Receipts that can't be stored

Steps 1 and 2 need a server that stores receipts, and someone who is signed in. Without that, both are replaced by one sentence that says why. They stay while the server can't be asked, because the device knows its own receipts. The other steps work offline.

## The card on the dashboard

From December 15 to April 15, the dashboard shows "Close 2026: 3 steps left" with a link. In December that is the running year, and from January the year before. It only shows when that year has expenses that belong in a pack.

It goes away when nothing is left and a pack was made, and comes back when something changed since. **Hide** counts for that year on this device.

## In the Tax Pack

An expense with `+no-receipt` and no receipt gets the note `No receipt exists` instead of `No receipt`. The summary lists them in a section of their own, not under what needs attention, and the README explains the difference. The card counts only the ones that are missing. A copy of an expense gets neither of the two tags.

## Testing

- What is left of a year is a plain function of its expenses, with tests for each step.
- The page is tested for each action, for Undo, and for a year without expenses.
- Two devices: both see an answer that one of them gave.
- In a real browser at phone width, with 500 expenses.
