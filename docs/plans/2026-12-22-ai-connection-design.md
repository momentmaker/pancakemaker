# AI connection

Part 2 of the roadmap in `2026-12-22-receipts-design.md`. It takes the place of the planned "Move from Wave" screen: a connected AI can do that move, and the connection stays useful afterwards.

## Problem

Some work on expenses is better described than clicked: compare two ledgers, sort a year of charges into categories, attach a folder of receipts, answer a tax question. People already have an AI that can do this, but it can't see or change their Pancakemaker data.

The goal is to let a person connect their own AI, ask it for the work, and undo anything it got wrong.

## Goals

- Connect any AI app that supports remote MCP servers, such as Claude.
- Choose read only, or read and edit, when connecting. Disconnect at any time.
- Changes are saved directly, reach every device through sync, and can be undone as a batch.
- The AI sees what the devices see, and its changes follow the same rules as theirs.
- Repeating an import adds nothing.
- Works on self-hosted copies. It hasn't been tried on Cloudflare's free plan, which gives a Worker 10 ms of CPU time per request. A longer history needs more, so it may need the paid Workers plan.

## Not in this part

- An AI inside Pancakemaker, or any AI cost for the server. The person's own AI does the thinking.
- Deleting categories or panels, starting or stopping a recurring series, changing settings, or anything about the account.
- Reading changes that a device hasn't synced yet.
- Changes that wait in the app for approval. The AI app can already ask before it uses a tool, and `preview` shows a change without saving it.

## How a person uses it

1. Settings has a new "AI connection" card with the address to add to the AI app, such as `https://api.pancakemaker.com/mcp`.
2. The AI app opens a Pancakemaker page. It shows the app's name, where access will be sent, and two choices: **Read only** (selected) or **Read and edit**.
3. The person signs in on that page with their email and a 6-digit code. The card can show a code, or the page can email one. Then they approve.
4. They ask their AI for something.
5. **AI activity**, linked from the card, lists each batch: the app, the time, a one-line summary, the number of changes, and Undo. Opening a batch shows every change, before and after.

The card also lists connected apps, with what each may do, when it was last used, and Disconnect.

The card says plainly that a connected AI, and the company that runs it, can see the expenses and receipts it reads.

## A copy that acts like a device

The server stores the sync log, not the current expenses. Working out the current state takes the rules for deleted categories, generated recurring charges and undo that already run on each device. Writing those rules a second time would let the two drift apart.

Instead, each connected person gets a Durable Object with its own SQLite database. It runs the same code as the app and behaves like one more device:

- **To read,** it applies the log entries since its last position, then answers.
- **To write,** it works out the change with the app's own functions, sends the resulting entries to the log, and then reads them back like any device.

The copy holds nothing of its own. If it's missing, damaged or out of date with the code, it's emptied and rebuilt from the log. A trial ran all of the app's migrations and applied 3,000 entries in a Durable Object without changes to that code, in about 0.1 seconds.

What it doesn't do: generate recurring charges. A device does that when it's opened, on the person's own date. The overview tells the AI when the latest change arrived.

### Shared code

The database interface, migrations, queries, apply rules and change functions move from `apps/web` to a new package, `packages/ledger`, used by both the app and the server. This is a move, not a rewrite, and it's the first pull request so that it can be checked by itself. Durable Objects allow 100 values per query, so queries that take longer lists are split.

## Tools

Amounts are decimal strings with a currency. Lists are paged. Each tool acts only for the person who approved the connection.

### Read

| Tool              | Returns                                                                                                |
| ----------------- | ------------------------------------------------------------------------------------------------------ |
| `get_overview`    | Routes, categories, panels, tags, currencies, receipt storage left, and when the latest change arrived |
| `search_expenses` | Expenses by date, text, amount, currency, category, panel, route, tag, and with or without a receipt   |
| `get_totals`      | Totals and counts for a date range, by month, category, panel, tag or route, kept apart by currency    |
| `get_receipt`     | A receipt's details, with the image itself, or a link that works for 15 minutes for a PDF              |
| `list_receipts`   | Receipts in the tray that aren't on an expense yet, with any details already read from them            |
| `list_activity`   | Recent batches and what each changed                                                                   |

### Edit

| Tool              | Does                                                                                               |
| ----------------- | -------------------------------------------------------------------------------------------------- |
| `add_expenses`    | Adds up to 100                                                                                     |
| `update_expenses` | Changes amount, date, description, category, panel or tags on up to 100                            |
| `delete_expenses` | Deletes up to 100, with their receipts                                                             |
| `create_category` | Adds a category to a route                                                                         |
| `expect_receipts` | Records which file belongs to which expense, up to 50 at a time, and returns the ways to send them |
| `link_receipt`    | Puts a receipt from the tray on an expense, or moves it to another one                             |
| `remove_receipt`  | Removes a receipt from its expense                                                                 |
| `undo_batch`      | Undoes a batch that this connection started in the last 24 hours                                   |

Every edit tool takes:

- `preview`: returns exactly what would change and saves nothing.
- `batch`: continues an earlier batch, so one job made of many calls is undone together. A batch can be continued for 24 hours by the connection that started it. Without it, a new batch starts, and `summary` is required.

A call saves everything or nothing. If one item is wrong, the answer says which and why.

### Avoiding duplicates

- **`external_id`:** an optional ID from the source, such as a transaction ID. The expense's own ID is made from it, so adding it again changes nothing and reports "already added". If the person deleted that expense, it's reported and not added back.
- **Possible duplicates:** an expense with the same currency and amount as an existing one, within 5 days, isn't added. The call returns both and adds nothing until the AI repeats it with that item marked as allowed. A deleted expense counts too, except one that an AI added and an undo removed.

### Following the app's rules

- The panel is chosen as the receipt form does it when the AI doesn't name one: the category's route's default panel if the currency matches, or else an active, non-recurring panel in that currency.
- One occurrence of a recurring charge can be edited or deleted. The first charge of a running series can't be deleted here, because that stops the series.
- Text is limited to 500 characters. `+` in a description isn't read as a tag. A tag from an AI can't contain `( ) " = | !`, because exported tags start with `+` and a spreadsheet could read them as a formula.
- An edit includes the version the AI last read. If the expense changed since, that item is refused and the current one is returned.

## Receipts

When an AI goes through a receipt, it knows which expense that receipt belongs to. The file itself can't travel through MCP, so the AI records the pair, and the file follows by one of three ways.

1. **The AI sends it.** `expect_receipts` takes an expense and a file name for each receipt, and returns an upload link for each one. An AI with access to the files, such as Claude Code, sends them itself.
2. **The person drops the files in once.** The same call also returns one page in Pancakemaker, "Add the receipts your AI read". It lists the expenses waiting for a file. The person drops all the files there, and each goes to its expense by file name. This is for an AI that read the receipts in a chat but can't send files.
3. **The files are already in the tray.** The AI uses `list_receipts` and `get_receipt` to read them, then `link_receipt` to put each on its expense.

On the page:

- The person must be signed in to the account the AI is connected to.
- Files are prepared by the app as usual, so photos are shrunk.
- A file whose name matches nothing, or more than one expense, isn't guessed. The person picks from the expenses still waiting, or leaves it in the tray, where the AI can link it later. Phones often give every photo the same name, so this has to be easy.
- The list stays for 30 days, and AI activity shows how many receipts a batch is still waiting for, with a link to the page.

For all three:

- An upload link accepts one file for one expense, checks type and size like the app does, works once, and lasts 15 minutes. Asking again gives new links for whatever is still missing.
- Each expected receipt counts toward the AI's limits when it's asked for, so a file the person drops in later is never refused because of them. A file for an expense that was deleted meanwhile goes to the tray. After the batch was undone, no file is accepted.
- Uploads count toward storage. The answer includes the space left.
- The receipt is linked as part of the AI's batch, so Undo covers it, including files the person dropped in later. It can include the vendor, date and total the AI read.
- The server can't shrink photos as the app does, so an AI that sends files is asked for a JPEG up to 2,000 pixels on the long side. Larger files are accepted up to the usual 5 MB.
- An expense that already has a receipt is refused unless the AI marks it as an extra one.
- An expense can be named by its `external_id` here too, so an interrupted upload can be repeated safely.

Reading a receipt through `get_receipt` uses no scans.

## Undo

Each batch is stored on the server with the before and after of every record. It's saved in the same database transaction as the changes, so a change can't exist without its record.

Undoing a batch:

- deletes expenses it added, with their receipts;
- puts back what it changed or deleted;
- removes receipts it attached, puts back ones it moved, and restores ones it removed;
- deletes categories it created, if they're empty.

Anything changed by someone else since then is kept and listed. A receipt added to an expense since then doesn't count as a change when an edit is undone, because the edit didn't touch receipts and the receipt stays. So is an added expense that the person reviewed, or that came back with a receipt it had before. Undo is itself a normal change, so it syncs to every device. It works for 90 days, except that receipt files are erased 30 days after removal, as they are today.

An undo can't be undone. So the person can undo any of their batches for 90 days in AI activity, but an AI only a batch that its own connection started in the last 24 hours, the same rule as for adding to one. For any other batch it's told to send the person to AI activity.

The app adds a charge of a recurring series by copying the newest one. Charges added after an AI's edit or deletion therefore keep what they copied when that change is undone. The undo leaves them as they are and says how many there are, on the screen and to the AI, and that new charges copy the newest one.

Undo needs a connection, because it runs on the server. The app syncs straight after it.

## Signing in and safety

- Sign-in uses OAuth 2.1 through Cloudflare's `workers-oauth-provider`, which keeps connections and hashed tokens in a KV namespace.
- The approval page is served by the API itself and can't be framed. It uses the existing sign-in codes with their existing limits, so it works on self-hosted copies without email.
- A read-only connection isn't shown the edit tools, and the server refuses them too.
- Connections end after 90 days without use.
- The person's ID comes only from the verified token, never from a tool's input.
- Text in expenses and receipts could contain instructions meant for the AI. The tools label it as data. The real protection is that the tools can't reach other people's data, can't erase anything for good, and leave a record that can be undone.
- Access is checked when a call arrives, when its turn comes, and in the write that saves it. After a disconnect nothing is saved, also from a call that was waiting. The person's own Undo needs no connection.
- Limits: 100 items per call; 1,000 changes and 5,000 log entries per batch; 2,000 changes, 10,000 log entries and 5,000 calls per person a day. An expense is one log entry, each tag put on it or taken off is one, a new tag is one more, and each receipt attached or removed is one. Undo isn't counted.
- Logs hold tool names, counts and errors. They never hold descriptions, amounts or receipts.

## When something fails

- If the log can't be written, nothing is saved, and the AI is told to try again. The copy only takes on a change after the log has it. If the answer was lost after saving, `list_activity` shows the batch, and `external_id` makes a repeat harmless.
- Changes to one person's copy run one at a time.
- A device that was offline and edited the same expense follows today's rules for two devices.
- If a person has never synced, the tools say to sign in on a device and sync first.

## Self-hosting

Setup asks whether to turn on the AI connection (default no). If yes, it creates the KV namespace and adds the Durable Object and the address to the generated config. `doctor` checks them. Without them, the card is hidden and everything else works as before. `--with-ai` turns it on later.

`--without-ai` turns it off. Every connected app stops at once, because the KV namespace and the address leave the config. The namespace itself, the Durable Object and the daily cleanup stay, so turning it on again brings the connections back. A copy that has had the Durable Object can't be deployed from a version before 1.15.0.

## Moving from Wave

This is the first real use, done after the release. The AI reads both Wave exports on the person's computer, and only the results go to Pancakemaker.

**Exports.** `accounting.csv` has one row per transaction line. Rows in the `Expense` account group are the expenses. Receipt files are named `YYYY-MM-DD-Vendor.ext`, with `(1)`, `(2)` and so on for repeats.

**Matching.** Currency and amount must be the same, with dates within 5 days. The closest dates pair first, and each expense is used once. Two equally good candidates with different names or categories are a question, not a match. So are the same amount 6 to 31 days apart, and amounts within 10% within 5 days.

**Receipts.** Pair by date and vendor. When one vendor has several different charges on a day, the AI opens the receipts to tell them apart.

**Order.** Compare, open the receipts for the undecided ones, show the person one summary, and wait for their answer. Then make the changes as one batch with Wave's transaction IDs as `external_id`, upload the receipts, and compare totals by category and month.

**Left to the person.** Purchases that Wave records as equipment, because they may be treated differently for tax. The AI lists them and doesn't add them by itself.

These steps become a short guide in the repo, so anyone leaving Wave can give it to their AI.

## Testing

**Shared code:** all existing web tests pass after the move, unchanged apart from import paths.

**Copy and devices**

- The copy and a device that applied the same log hold the same data. The existing random two-device test gains the copy as a third device.
- A copy that's emptied and rebuilt gives the same answers.
- A failure at each step of a write leaves no half-saved change.

**Tools**

- Each edit, its preview, and its undo. A preview saves nothing and matches what's then saved.
- Undo keeps later edits by the person.
- Repeated `external_id`, possible duplicates, stale versions, limits, and lists over 100 values.
- The first charge of a series can't be deleted.
- Dropped files reach the right expense by name. Repeated, unknown and identical names wait for the person's choice.

**Safety**

- One person can't read, change, undo or upload to anything of another's, including with guessed IDs and links.
- A read-only connection can't edit. A disconnected one can't do anything.
- Upload links expire, work once, and refuse wrong types and sizes.
- The receipts page works only for the account it was made for.
- The approval page rejects a wrong code, a reused form and an unknown app.

**By hand:** connect Claude Code and one browser-based AI app to a local copy with invented data, then to the live site with a read-only connection, before any real edits.

## Order of work

1. Move the shared code to `packages/ledger`.
2. The server copy, sign-in, read tools, and the Settings card.
3. Edit tools, batches, undo, and AI activity.
4. Receipt tools and the page for dropping in files.
5. Self-hosting, README and the guide for leaving Wave.

Each is its own pull request. They're released together as 1.15.0. Then the Wave move.
