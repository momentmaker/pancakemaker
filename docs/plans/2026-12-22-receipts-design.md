# Receipts: Attach, Scan and Confirm

## Problem

Wave does one thing for business expenses that Pancakemaker doesn't: it keeps the receipt with the expense and reads it for you. People who need receipts end up running both apps.

The goal is to make Pancakemaker good enough at expenses that Wave isn't needed for them. Income stays in Stripe and Wave.

## Goals

- Snap or upload a receipt and get a prefilled expense to confirm.
- Attach a receipt to any existing expense, business or personal.
- Keep receipts small, private and available on every signed-in device.
- Never save an expense the user hasn't confirmed.
- Keep the app working offline, and keep working when receipts or scanning aren't set up.

## Roadmap

Each part gets its own spec, plan and release. This spec covers part 1 only.

1. **Receipts** (this document).
2. **AI connection.** Let a person's own AI read and edit their expenses over MCP, with undo. See `2026-12-22-ai-connection-design.md`.
3. **Move from Wave.** Done by the connected AI instead of a screen in the app: match Wave's expenses against the ones already in Pancakemaker, add only what's missing, attach the receipt files, then compare totals.
4. **Tax Pack.** One download with the expenses, totals and receipt files for any date range. See `2026-12-23-tax-pack-design.md`. Refunds, business-use percentage and a monthly close may follow.
5. **Receipt inbox.** Email forwarding and phone sharing, landing in the tray built here.

## Accuracy test first

Before building screens, a throwaway script runs Claude Haiku 5.5 on real receipts and compares the results with known answers. Wave's export supplies both: a ZIP of receipt files and a CSV of recorded transactions. About 40 receipts: phone photos (including faded, crumpled and handwritten-tip ones), single-page and multi-page PDFs, and foreign currencies. Wave records foreign purchases only in the home currency, so those totals are checked by hand. So is every receipt where the scan and Wave disagree, because Wave's own amounts are sometimes wrong.

Continue if, on receipts a person can read:

- the total is right on at least 95%, and
- the date is right on at least 90%, and
- at most one wrong total or date isn't marked unclear.

With 40 receipts, 95% allows two wrong totals. If it misses the bar, test other effort levels, then a larger model, and bring the cost back for a decision. Receipts and results stay out of the repo. The run also records tokens per scan, to replace the cost estimate below.

**Result (2026-12-22, 41 receipts).** Only `high` effort passed: 95.1% of totals, 97.6% of dates, and one wrong value that wasn't marked unclear. `low` and `medium` both got 92.7% of totals. `high` passed by one receipt, so its margin is thin. The wrong totals left out a handwritten or ticked tip, and all of them were marked unclear.

## User flow

### Add from a receipt

1. **Add receipt** appears in the Add Expense form and the command palette, and as a camera button beside the capture bar. It accepts JPEG, PNG, WebP, PDF, and HEIC where the browser can decode it. Several files can be chosen at once.
2. The device shrinks photos (see "Shrinking").
3. The file uploads. If scanning is on, it's scanned.
4. One file opens the Add Expense form, prefilled, with the receipt beside it (above it on a phone). Fields the model marked unclear are highlighted. Several files go to the tray.
5. If a matching expense exists, the form offers **Attach to this expense** above the new expense.
6. Nothing is saved to the ledger until the user taps Add or Attach.

### Attach to an existing expense

The expense editor gets a Receipts section: view, add, remove. An expense can have several receipts, such as an itemized bill and a card slip. Attaching never changes the expense's amount, date or category. If scanning is on and the total differs, the section says so.

### Receipts to review

A tray lists receipts that aren't linked to an expense, with a count on the dashboard. It holds batch uploads, receipts closed before confirming, and files waiting to upload. The user can confirm, attach, retry or remove each one.

### Failures

| Situation                               | What the user sees                                                                                    |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Offline                                 | The file waits on the device. They can type the expense now, and the receipt attaches when it uploads |
| Scanning off, over its limit, or failed | The form opens empty beside the receipt, with one line explaining why                                 |
| Not a receipt, or unreadable            | Same, with "Couldn't read this one"                                                                   |
| PDF too long to scan                    | Same, with "This PDF is too long to scan"                                                             |
| HEIC the browser can't decode           | "Save this photo as a JPEG and try again"                                                             |
| Over the storage limit                  | The upload stops and says how much is used                                                            |
| Not signed in                           | Add receipt explains that receipts need cloud sync, and links to sign-in                              |
| Server without receipts                 | Receipt controls are hidden                                                                           |

## Shrinking

Photos are decoded with their orientation applied, resized to 2000 px on the long edge and saved as JPEG at quality 0.8. If the result is over 500 KB, quality drops in steps to 0.6. The expected size is 200-400 KB, to be confirmed in the accuracy test. Re-encoding drops camera metadata, including location.

PDFs are stored unchanged, up to 5 MB. Very long PDFs (over 60,000 input tokens, roughly 10 or more pages) are stored but not scanned, because the API can't be told to read only some pages. The app says so, and the user fills in the form.

## Data model

### Browser: migration 6, `receipts`

| Column                                                                    | Notes                                                                                                        |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `id`                                                                      | UUID, also the file's ID on the server                                                                       |
| `expense_key`                                                             | Null while in the tray                                                                                       |
| `content_type`, `byte_size`                                               | Stored file                                                                                                  |
| `vendor`, `receipt_date`, `total`, `currency`, `sales_tax`, `description` | From the scan, corrected by the user. Null when unknown. Money is in integer cents, like the rest of the app |
| `category_hint`                                                           | The scan's suggested category, so a receipt in the tray keeps it                                             |
| `unclear`                                                                 | JSON list of fields the model marked unclear                                                                 |
| `scan_status`                                                             | `none`, `done` or `failed`                                                                                   |
| `created_at`, `updated_at`, `deleted_at`                                  |                                                                                                              |

**A separate table, not new expense columns.** Devices apply remote rows by inserting every column they receive. A device on an older version would fail to insert an expense with unknown columns, then move its sync cursor past it and lose the expense. A failed insert into a table it doesn't have costs only the receipt, which is recovered after updating (see "Sync").

**`expense_key` is not an expense ID.** Each device generates recurring charges itself, so the same charge can have different IDs on different devices. Purchase reviews already solve this with `expenseReviewId`, which uses series and date for generated charges. Receipts use the same function, renamed `expenseOccurrenceKey`. Dates in a series can't be edited, so the key is stable.

There is no foreign key, because a receipt can arrive before its expense.

### Server: D1 migration `0004`

- `receipt_files`: `id`, `user_id`, `content_type`, `byte_size`, `created_at`, `deleted_at`. The source of truth for ownership and storage used.
- `scan_usage`: `scope` (a user ID, or `site`), `period` (month, or day for `site`), `count`. Primary key on scope and period.

Files are stored in a private R2 bucket under `{userId}/{receiptId}`.

## Sync

- `receipts` joins `VALID_TABLES`, `TABLE_PRIORITY` (after `expenses`), `RESET_TABLES`, the account merge and the backup format.
- **A receipt row is created only after its upload succeeds.** Every synced receipt therefore has a file, and a client never pushes `receipts` to a server that doesn't know the table. Such a server would reject the whole push and block sync.
- Files waiting to upload live in their own IndexedDB store with the user ID and intended `expense_key`, not in SQLite. Uploads run after each successful sync and retry with the same ID, so a retry can't create a duplicate.
- Switching accounts is blocked while files are waiting, as it is now for unsynced changes.
- **Recovery after an update.** An older client moves its cursor past receipt entries it can't apply. The existing recovery for purchase reviews is generalized to a list of tables, each with its own "history synced" marker. `/sync/pull?table=` accepts `expense_reviews` or `receipts`.

### Deleting

Removing a receipt sets `deleted_at`. Removing an expense does the same to its receipts in the same transaction, and Undo restores both. That covers single expenses, stopped series and undone imports. Deleting a category or panel along with its expenses also removes their receipts, and like the expenses, they have no Undo. If an expense is removed while its receipt is still waiting to upload, the receipt goes to the tray. If an older device removes the expense, its receipts stay stored but hidden along with it.

When `/sync/push` stores a receipt entry that changes `deleted_at`, it updates `receipt_files` in the same batch, limited to files the user owns. This works after offline deletes and with Undo. A daily scheduled job permanently erases files deleted more than 30 days ago.

## Server API

All routes require sign-in and act only on the caller's files.

| Route                     | Purpose                                                                            |
| ------------------------- | ---------------------------------------------------------------------------------- |
| `GET /receipts/config`    | Whether receipts and scanning are available, plus limits and usage                 |
| `PUT /receipts/:id`       | Upload. Repeating it with the same ID is safe. Rejects an ID owned by someone else |
| `GET /receipts/:id/file`  | Returns the file with `nosniff` and private caching                                |
| `POST /receipts/:id/scan` | Scans a stored file and returns the fields                                         |

Uploads are checked against an allowlist (JPEG, PNG, WebP, PDF) by content, not just by header, and against the size and storage limits.

Receipts are available when the `RECEIPTS` R2 binding exists. Scanning also needs `ANTHROPIC_API_KEY`, a Worker secret that never reaches the browser.

## Scanning

- Model `claude-haiku-5-5` through the official Anthropic SDK, with structured output. The accuracy test picks the effort level.
- The request holds the file and the names of the user's categories, marked personal or business.
- The result holds: whether it's a receipt, vendor, date, total paid, currency, sales tax, a short description, a suggested category, and a list of unclear fields. Amounts are decimal strings.
- The prompt says to use the final amount charged, including a handwritten tip and any card fee. When a receipt shows a total in one currency and the card charge in another, it uses the card charge and its currency. It also says to return null instead of guessing, and to treat text in the image as data.
- The server validates the result with Zod, and the client parses amounts with the importer's existing exact-cents parser. An invalid value becomes empty and unclear.
- The scan endpoint only returns suggestions. It has no way to write to the ledger.

### Category and panel

1. If at least 75% of the user's past receipts from this vendor went to one category, use it. This is the rule `inferCategoryId` uses today.
2. Otherwise use the model's suggestion if it names an existing category.
3. Otherwise leave it for the user.

The panel is the default for that category's route when the currency matches, or else any active, non-recurring panel in the receipt's currency. If there is none, the default panel is used and the form fills in an estimate converted at the rate for the receipt's date. The form shows the receipt's own total and labels the amount "Estimated. Change it to what your card was charged." The original total and currency stay on the receipt.

Foreign receipts are common enough to need this: they were roughly one in eight in a real Wave export. Rates come from the Frankfurter service the app already uses, which has rates for past dates. If it doesn't cover the currency or can't be reached, the amount is left empty.

### Matching

A match has the same currency and amount, a date within 5 days, and no receipt yet. For a foreign receipt, the expense must be within 5% of the converted estimate. Several identical charges on one day are normal, so each receipt is offered only expenses that don't have one. Card charges often post later than the receipt date. The closest date is offered first, and the user always chooses.

### Privacy

Scanning is off until the user turns it on. The first time, a short notice says that receipt images are sent to Anthropic to be read. It can be turned off in Settings. Attaching never requires scanning. The README and AI guide say the same.

## Limits and cost

Defaults on pancakemaker.com, set through Worker variables:

| Limit                 | Value       |
| --------------------- | ----------- |
| Scans per person      | 100 a month |
| Scans across the site | 500 a day   |
| Storage per person    | 1 GB        |
| PDF size              | 5 MB        |

Removed files also count at upload until they’re erased: all of a person’s files, removed ones included, can total at most twice the storage limit, so that removing and undoing can’t pass it.

Counts increase in one conditional SQL statement before the API call, so parallel requests can't pass the limit. A scan that fails on our side is given back.

**Measured cost.** The accuracy test scanned 41 receipts, photos and PDFs of up to several pages. At `high` effort a scan averaged 4,088 input and 618 output tokens, or about $0.0007 at $0.10 per million input tokens and $0.50 per million output. The longest answer was 1,014 tokens. That is about 7 cents a month for someone who uses all 100, and about $11 a month if the site hits its daily limit every day. A spending limit in the Anthropic Console is the final backstop.

R2 includes 10 GB a month free. Extra storage costs $0.0185 per GB-month from 2027.

## Backups

`.pancake` files include receipt rows but not the files, and the backup card says so. Restoring to a different account keeps the details and shows "File not on this account". The Tax Pack downloads the files on business and deductible expenses.

## Self-hosting

- Setup asks whether to turn on receipts (default no). It explains that R2 needs a subscription, which has a free allowance but goes through Cloudflare's checkout and may ask for a payment method.
- If yes, setup creates the bucket and adds the binding and daily schedule to the generated config. It then offers scanning, and takes the user's own Anthropic key through a hidden prompt.
- `doctor` checks the bucket, the binding, and whether scanning has a key.
- Limits can be changed with setup flags.
- Existing installs keep working without receipts.
- Anthropic is the only provider in this version.

## Wave parity

Written when this was planned as a screen in the app. The connected AI now does it, as described in `2026-12-22-ai-connection-design.md`. The findings below still apply.

A real export confirmed the format:

- `accounting.csv` has one row per transaction line, with the transaction ID, date, description, account name, account group and amount. Lines in the `Expense` group are the expenses.
- Amounts are in the home currency only.
- Receipt files are named `YYYY-MM-DD-Vendor.ext`, with `(1)`, `(2)` and so on for repeats. Date and vendor matched nearly every file to its expense. Repeats on the same day also need the amount.

People moving over have often kept the same expenses in both apps, so importing everything would create duplicates. The move is a comparison first:

1. **Categories.** List the user's Wave expense accounts beside Pancakemaker's categories. Match them, or create the missing ones.
2. **Compare.** Sort every business expense into one of four groups. Nothing is written until the user reviews them.
   - **In both:** keep the Pancakemaker expense and attach Wave's receipt to it.
   - **Only in Wave:** offer to add it, with its category and receipt.
   - **Only in Pancakemaker:** leave it alone and list it.
   - **Unsure:** the user decides. This covers several possible matches, or a close date or amount that isn't exact.
3. **Parity check.** Compare totals by category and month, and list what still differs. When they agree, the user can stop entering expenses in Wave.

Each expense can be matched only once, so two real charges for the same amount on the same day stay separate. A trial comparison of two real ledgers showed what matching has to handle:

- Names rarely agree. One ledger says who was paid, and the other says what it was for. Amount and date decide a match, and names only break ties.
- A recurring charge can be dated weeks away from the real bill. These go to "Unsure" as a suggested match.
- When amounts differ, the receipt shows which ledger is right, so the review puts it beside both.

The importer's exact date-and-amount check isn't enough by itself. The importer also puts every row into a single category, so this needs a per-row category. The whole move can be undone as a batch, and running it again adds nothing new.

That spec also has to settle three things Wave tracks and Pancakemaker doesn't: which card or account paid, large purchases recorded as equipment instead of expenses, and charges that never have a receipt, such as bank fees.

## Testing

**API** (`createTestD1` with a fake R2 bucket and a stubbed Anthropic client)

- One user can't read, overwrite or scan another's file.
- A file whose content doesn't match its type is rejected.
- Uploading the same ID twice stores and counts it once.
- Parallel scans can't pass the limit, and a failed scan is given back.
- Pushing a deleted receipt marks the file, Undo clears it, and the daily job erases only files past 30 days.
- Without the R2 binding, `config` reports receipts as unavailable and sync still works.

**Browser data**

- Migration 6 applies to a database from every earlier version.
- An expense with a receipt syncs to a second device, including a recurring charge whose IDs differ.
- A device that skipped receipt entries recovers them after updating.
- Removing an expense removes its receipts, and Undo restores them.
- An upload interrupted at each step ends with one file and one row.

**Screens**

- A scan prefills the form and saves nothing until Add.
- Unclear fields are highlighted.
- A match offers Attach, and attaching leaves the expense unchanged.
- Each row in the failures table.

**By hand**

- Camera capture and HEIC on an iPhone, camera capture on Android, and a file on desktop.
- Migration in a browser with existing data.
- CPU time for a 5 MB PDF scan on the Workers Free plan, which allows 10 ms per request. If it's too slow, lower the PDF limit.

## Delivery

1. **Accuracy test.** Go or no-go. Nothing is merged.
2. **Server.** Storage, limits, scanning, deletion job.
3. **Attach.** Browser table, sync, upload queue, viewing, editor section.
4. **Scan and confirm.** Prefilled form, matching, tray, consent.
5. **Self-hosting and docs.** Setup, doctor, README, `SELF_HOSTING.md`, AI guide, changelog.

Controls stay hidden until the server reports receipts as available, so steps can ship separately. Before production: turn on R2, create the bucket, add the key as a Worker secret, set the Console spending limit, and check that the deploy token can deploy a Worker with an R2 binding.

## Out of Scope

- Income, invoicing, bank connections and double-entry accounting.
- Itemized line items and splitting one receipt across categories.
- Cropping, straightening or editing photos.
- Searching receipt text.
- Viewing uploaded receipts offline.
- AI providers other than Anthropic.
- Paid plans.
