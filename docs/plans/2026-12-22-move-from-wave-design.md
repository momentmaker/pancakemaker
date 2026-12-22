# Move from Wave

Part 2 of the roadmap in `2026-12-22-receipts-design.md`.

## Problem

People who used Wave for business expenses have months of expenses and receipts there, often with some of the same expenses in Pancakemaker. Importing everything would create duplicates, and the current importer puts every row in one category and can't attach receipts.

The goal is to bring over what's missing, attach Wave's receipts, and show that both apps agree, so the person can stop entering expenses in Wave.

## Goals

- Compare first. Nothing is saved or uploaded until the person confirms.
- Never create a duplicate, including when the move is run again or on a second device.
- Attach each receipt to the right expense, or ask.
- Undo the whole move.
- Let AI make the undecided choices for anyone who wants that, and leave one final confirm.
- Work without AI, and add expenses without receipts when the server has no receipt storage.

## Not in this part

- Income, invoices, transfers and payments. They stay in Wave.
- Refunds, "no receipt needed" and business-use percentage. These come with the Tax Pack.
- Other apps' exports. Only Wave's format is read.
- An outside AI agent running the move. That needs MCP access, part 5.

## What Wave exports

Two downloads:

- **Accounting export**, a ZIP containing `accounting.csv`. It has one row per transaction line. Rows in the `Expense` account group are the expenses. The other rows of the same transaction show which card or account paid.
- **Receipts export**, a ZIP of files named `YYYY-MM-DD-Vendor.ext`, with `(1)`, `(2)` and so on for repeats.

The CSV gives amounts in the home currency but doesn't name it, so the screen asks and suggests the app's base currency.

## The screen

Settings gets a "Move from Wave" link beside "Import expenses". The screen has four steps.

1. **Files.** Choose both ZIPs, or the files inside them, because Safari unzips downloads by itself. The receipts export is optional. Confirm the currency, choose which years to bring over (all by default), and choose whether to save the paying card as a tag (off by default). A phone works, but the screen suggests a computer.
2. **Categories.** Each Wave category that has expenses is listed beside a Pancakemaker business category. Matching names are filled in. The others need a choice: an existing category or a new one with Wave's name.
3. **Review.** The groups below, each with a count and total. Groups that need a decision come first.
4. **Confirm.** A summary of exactly what will change: expenses added, receipts attached, amounts changed, categories created. Then one button.

After confirming, receipts upload with a progress count, and the parity check appears.

### Review groups

| Group                | Default                              | The person can                                       |
| -------------------- | ------------------------------------ | ---------------------------------------------------- |
| In both              | Keep it, attach Wave's receipt       | Say they're different expenses                       |
| Unsure               | None; needs a choice                 | Pick the match, or add it as new                     |
| Only in Wave         | Add, with category and receipt       | Untick it, or change the category                    |
| Same-day receipts    | None; needs a choice                 | Say which receipt belongs to which charge            |
| Equipment            | Unticked, with a short note on taxes | Tick it and choose a category                        |
| Refunds              | Listed, not added                    | Nothing here                                         |
| Only in Pancakemaker | Listed, left alone                   | Nothing here                                         |
| Moved before         | Skipped                              | Finish missing receipts, or restore one they removed |

Unsure and same-day items show the receipt beside both sides. A choice left open doesn't block the move: that expense is skipped, or its receipt is left off, and the summary says so. Running the move again offers it again.

## Matching

Only live expenses in the business route are compared.

**In both** means the same currency and amount, and dates within 5 days. The closest dates pair first, and each expense is used once. If another candidate with a different name or category is equally close, the pair goes to Unsure. A trial on two real ledgers showed why: a few charges had the same amount on the same day for different things, and a wrong pair would attach the wrong receipt.

**Unsure**, as a suggested match, also covers:

- the same amount 6 to 31 days apart, which is usually a recurring charge dated by its series, not its bill;
- amounts within 10%, and dates within 5 days;
- an expense in another currency within 5% of its converted amount, and within 5 days.

If the amounts differ, the person can keep theirs or use Wave's.

**Receipts** pair with a Wave transaction by date and vendor name, ignoring case and punctuation. If several files share a date and vendor, and the charges have the same amount, their order doesn't matter. If the amounts differ, they become same-day receipts. A file that pairs with nothing is listed and not uploaded.

If the matched expense already has a receipt, Wave's isn't attached unless the person asks for it.

## What gets saved

- **Expense:** Wave's date, amount and description, followed by its memo if there is one, cut to 500 characters. `+` in the text isn't read as a tag. It goes in the business route's default panel if the currency matches, or else any active, non-recurring panel in that currency. If there is none, the screen asks the person to create one first.
- **Split transactions:** one expense per expense line. The receipt goes on the first.
- **Card tag**, if chosen: made from the account name in Wave, using the app's tag rules.
- **Receipt:** prepared like any other receipt, so photos are shrunk and PDFs are kept. The vendor and date come from Wave. The total stays empty because Wave's amount may not be what the receipt says.

Expenses, categories, tags and amount changes are written in one local transaction and then synced as usual.

### Running it again

Each expense and receipt ID is a hash of the user ID, Wave's transaction ID and the line number, in UUID form. The same export always gives the same IDs, so a second run or a second device recognizes what was already moved. This needs no new synced fields.

An expense the person deleted after the move isn't added back unless they tick it, which restores it.

## Uploading receipts

- Files are read from the ZIP one at a time. The ZIP can be over 100 MB and must never be loaded whole.
- One receipt is prepared, queued and uploaded before the next is read, because the waiting list keeps whole files in memory.
- Before confirming, the screen compares an estimate with the storage left and says if it won't fit.
- If the page closes or the connection drops, choosing the ZIPs again continues with what's missing. The progress screen says so.
- A file that's refused is listed with the reason. The rest continue.
- Attaching receipts needs sign-in and receipt storage. Without them, the expenses still move, and the receipts can follow later the same way.

## Let AI decide

A button on the Review step: "Let AI decide the rest". It fills in open choices and never saves anything.

AI is asked only about what the rules left open:

- **Categories:** Wave's category names against the person's. It picks one or suggests a new one.
- **Unsure pairs:** whether two entries are the same purchase, from their names, dates, amounts and categories.
- **Receipts:** for same-day receipts and pairs whose amounts differ, it reads the receipt's total and date.

The app applies those answers with fixed rules:

- A same-day receipt goes to the one charge with its exact total.
- When amounts differ, the side with the receipt's exact total is right. If that's Wave's, the amount change is selected.
- If the answer is unclear, a total matches neither or both sides, or the receipt can't be read, the choice stays open for the person.

Then it goes to Confirm. "Chosen by AI" lists each choice with a short reason, and any can be changed. Amount changes to existing expenses are always listed separately.

AI never confirms the move, deletes anything, ticks equipment, or changes an expense that has no match in Wave.

### Privacy and cost

It uses the same scanning choice and notice as receipts. The notice also says that names, dates, amounts and category names of the undecided expenses are sent to Anthropic. Nothing else is sent, and matched expenses never are.

Each receipt read counts as one scan toward the monthly limit, and so does the request about categories and pairs. The button shows how many it will use. If the limit runs out, what's done is kept and the rest stays open. A scan averages about $0.0007, so a move costs a cent or two.

### Server

Two new routes. Both require sign-in, use the scan limits, give the scan back if the call fails, and return 503 without a key.

- `POST /receipts/read` reads a file sent in the request body and returns the same fields as a scan. It stores nothing, so an abandoned move leaves no files behind. It shares its checks for size, type and PDF length with the existing routes.
- `POST /move/suggest` takes up to 100 category names from each side and up to 50 pairs, with text lengths capped. It returns a category or "new" for each name, and "same", "different" or "unclear" with a short reason for each pair. Anything not on the lists sent is dropped.

Names in the export and text on receipts are data. The answer has a fixed shape, and the app only accepts choices it already offered, so text inside them can't cause any other change.

## Parity check

A table for the chosen years, by category and by month: Wave's total, Pancakemaker's total and the difference. Each difference opens to the expenses behind it: only in Pancakemaker, skipped, an amount that was kept, or a refund. Other currencies are listed separately, not converted.

When nothing is unexplained, it says the person can stop entering expenses in Wave. Choosing the exports again shows a fresh check at any time.

## Undo

The finished screen, and the "Move from Wave" screen later on the same device, offer "Undo this move". It:

- deletes the expenses it added, with their receipts;
- removes the receipts it attached;
- puts back amounts it changed;
- deletes categories it created, if they're empty.

Anything edited since the move is kept and listed. Undo works after other devices have synced. Removed files are erased after 30 days, as usual.

The record of the move is kept in a new local table (web migration 9) and isn't synced, so Undo is offered only on the device that made the move.

## Errors

- A CSV without the expected columns: "This doesn't look like Wave's accounting export", and which column is missing.
- A row with an unreadable date or amount is listed and not added.
- The ZIPs chosen in the wrong order are recognized by their contents.
- An entry that unpacks to more than the size limit is refused while it's being read.
- If an expense changed while the person was reviewing, confirming refreshes the comparison first and says so.

## Testing

**Web**

- Parsing: split transactions, repeats, refunds, equipment, bad rows, missing columns.
- Matching: ties, dates 5, 6, 31 and 32 days apart, each expense used once, recurring charges, other currencies.
- Receipts: repeated names, equal and different amounts, files with no expense.
- Running twice adds nothing. Running on a second device after sync adds nothing.
- Undo restores everything except later edits, and a move after Undo works.
- An interrupted upload continues without duplicates.
- AI answers fill only open choices. Unclear, invented and conflicting answers leave the choice open.
- Two devices agree after a move and after its undo.

**API**

- `/receipts/read` stores nothing, and refuses wrong types, large files and long PDFs.
- `/move/suggest` drops answers that weren't offered and enforces its limits.
- Both hold the scan limits when requests arrive together, and give scans back on failure.

**By hand**

- A trial with a real export in a separate browser profile, compared with counts worked out by a separate script. Real data stays out of the repo.
- Memory while reading a ZIP over 100 MB, in Chrome and Safari.

## Order of work

1. Read the exports, compare, move and undo, without receipts.
2. Attach and upload receipts, and the parity check.
3. Let AI decide.

Each is its own pull request. They're released together as 1.15.0. The README and AI guide change with the part they describe.
