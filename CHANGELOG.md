# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/), and this project adheres to [Semantic Versioning](https://semver.org/).

## [1.23.0] - 2026-12-31

### Added

- **See the receipt where you check it.** PDFs show right beside the Add Expense form and in the details of an expense, like photos do. Choose the receipt to see it in full size, and choose it again to zoom. PDFs also show offline.
- **The amount lights up on the receipt.** When a PDF contains text, the amount you enter is marked where the receipt says it, even on a later page. Photos and scans have no text to search.
- **Receipts to review** has a small picture of each receipt, so you can tell them apart without opening them.

### Changed

- When an expense has a receipt, **Add receipt** makes way for a small **+ Add another**.
- The installed app is about 2 MB larger, because it brings its own PDF viewer. Phones can't reliably show a PDF inside a page.

## [1.22.3] - 2026-12-24

### Changed

- The app comes with its own fonts, so opening it no longer contacts Google.
- Links to the app have a new picture when you share them.
- The [README](README.md) shows what the app does in pictures, and lists what leaves your device and when. The part about working on the code moved to [CONTRIBUTING.md](CONTRIBUTING.md).

## [1.22.2] - 2026-12-24

### Added

- Press `/` on a desktop to search.

### Changed

- All dropdowns look alike. The arrow no longer sticks to the border, and in Chrome, Edge and Safari 27 or later the opened list has the style of the app too. Phones keep their own list.
- The dropdown for the base currency is only as wide as it needs to be.

### Fixed

- When you choose a link by its letter with `f`, that letter no longer works as a shortcut too. For Settings, the letters came back on the next page.
- After undoing what an AI did, the note no longer stays at "Syncing this device…" when the sync is very quick.

## [1.22.1] - 2026-12-24

### Changed

- The [demo](https://demo.pancakemaker.com/) has two years of sample expenses for each persona, so you can compare years there and look back at a year in pancakes.

### Fixed

- **Try it free** in the demo opens the app. On demo.pancakemaker.com it led back to the demo.
- On a phone, the Share button of the demo is no longer hidden under the **+** button.

## [1.22.0] - 2026-12-24

### Added

- **Receipts by email.** Forward a receipt to `receipts@pancakemaker.com` from the address you sign in with, or share a photo or file through your phone's Mail app. It waits in **Receipts to review**, and nothing becomes an expense until you confirm it.
  - Attached PDFs and pictures are saved, also the HEIC photos of iPhones. When the email itself is the receipt, it's saved as a PDF.
  - Only emails that provably come from your address count. If something in one couldn't be saved, you get an answer that says what.

## [1.21.0] - 2026-12-24

### Added

- **Year in pancakes.** A short look back at your year in up to nine cards: how many pancakes you flipped, your regular, your biggest one, the longest quiet stretch, what rose and what sank, and more. Open it from the Yearly review or the command palette. From December 15 to January 31 the dashboard leads there too.
- **Share a card.** You see the picture before it leaves your device. It shows no amounts and no names of expenses unless you switch them on. The names of your categories are always in it, and the preview says so. Pictures are made on your device, and nothing is uploaded.

### Changed

- The picture of a trip recap breaks its lines between words.

## [1.20.0] - 2026-12-24

### Added

- **Close the year.** One page shows what is left before your taxes, for all Business expenses and Personal ones tagged `+deductible`:
  - receipts that aren't on an expense yet
  - expenses without a receipt, the most expensive first. **There is none** settles one that never had a receipt.
  - possible duplicates, side by side, to delete one or keep both
  - expenses without a name
  - the Tax Pack of the year, with a note when something changed since you made it
- Open it from the Yearly review, **Settings → Export Data** or the command palette. From December 15 to April 15 the dashboard leads there too.

### Changed

- The Tax Pack tells a missing receipt from one that doesn't exist.

## [1.19.0] - 2026-12-24

### Added

- The server can receive receipts by email. This is switched off for now, so nothing changes in the app yet.

## [1.18.0] - 2026-12-24

### Added

- **Compare two years.** The Yearly review now shows both years side by side in each month, and you can choose which earlier year to compare with.
- **What changed.** Categories are listed by how much they moved. Open one to see why, name by name: what is only in one of the years, what you bought more or less often, and what cost more or less per time.
- **Price changes.** Recurring charges with a new price, and what each one adds or saves per year.
- **What next year already costs.** The page of the current year adds up what your monthly and annual charges will cost in the next one.

### Changed

- When Personal or Business has too few months of expenses in one of the two years, it is left out of the comparison, with a note that says why.

## [1.17.0] - 2026-12-24

### Added

- **Change the day a monthly charge repeats on.** Open any charge of the series and choose a day under **Repeats on day**. It applies from the first month that has no charge yet, and charges already added keep their dates.
- A connected AI with edit access can move a monthly series to another day, or stop a series after a charge it names. Both show in **AI activity** with **Undo**. Undoing a move changes only months that have no charge yet, like the move itself.

## [1.16.2] - 2026-12-24

### Fixed

- `npm run setup`, `npm run doctor` and `npm run sign-in-link` work again for self-hosted copies. In 1.16.1 they stopped with "Couldn't find wrangler".
- The web app is published again with each release. 1.16.1 only reached the server, but it changed nothing in the app.

## [1.16.1] - 2026-12-24

### Changed

- The server runs on a newer version of Cloudflare's Workers runtime. Nothing changes in the app.
- Setting up your own copy needs Node 22.12 or later. Setup tells you if yours is older.

## [1.16.0] - 2026-12-24

### Added

- **Tax Pack.** One ZIP for your accountant or an AI, with your Business expenses and Personal ones tagged `+deductible`. Choose the dates under **Settings → Export Data**. The command palette opens it too. Inside are:
  - a summary to read or print, with totals by category and month and a list of what needs attention
  - a CSV of the expenses, with the exchange rate used for each one
  - your receipt files, in one folder per category
  - a README that tells an AI how to read it all and what to ask you
- The Tax Pack converts other currencies at the European Central Bank's rate for the day of the expense, or the last one up to 10 days before it. Expenses in a currency without rates get their own total.
- If some receipts or the exchange rates can't be downloaded, you can try again or go on without them. The Tax Pack then says what is missing.

### Changed

- The Tax Pack replaces the Tax Envelope. The totals are now in the summary instead of the CSV, and the CSV no longer has the panel. **Download CSV** still has it.

## [1.15.0] - 2026-12-24

### Added

- **Connect your own AI.** An AI app such as Claude can answer questions about your expenses. If you allow it, it can also add, change and delete them. Copy the address under **Settings → AI connection**, then approve the app with a sign-in code. It needs cloud sync, and the company that runs the AI can see what it reads. [How to connect an AI app](https://pancakemaker.com/ai-guide.md#connect-an-ai-app).
- **Receipts through your AI.** It can say which receipt file belongs to which expense and send the files, or give you a page where you add them all at once. It can also move or remove receipts.
- **AI activity** lists every job a connected AI did and what changed. **Undo** takes back a whole job for up to 90 days and keeps what was changed since. You can disconnect an app at any time.
- **Leave Wave with your AI.** A [guide](https://pancakemaker.com/leaving-wave.md) for moving expenses and receipts from Wave without adding what is already in Pancakemaker.
- Self-hosted copies can turn on the AI connection with `npm run setup -- --with-ai`, and off with `--without-ai`. It may need Cloudflare's Workers Paid plan.

### Changed

- A sync you ask for while another is running now follows it, so it includes your latest changes.

### Fixed

- A stopped recurring series stays stopped when another device edits it before syncing. Undoing the stop brings its charges back on every device.
- A receipt added to an expense that another device deleted shows in **Receipts to review**, and returns to the expense if it comes back. Receipts already hidden this way show after the update.
- Devices agree more often on recurring charges in a category or panel that one of them deleted. In rare cases such a charge can still show on one device only. Syncing all devices before you delete a category or panel avoids it.

Update all your devices. A device on an older version can start a stopped series again by editing it, and keeps hiding receipts of deleted expenses.

### For people who run their own server

**Turning the AI connection off.** On a copy set up with `npm run setup`, run `npm run setup -- --without-ai`. If you deploy with your own `workers/api/wrangler.toml`, remove its `OAUTH_KV` binding and deploy. The Settings card disappears and connected apps stop working. **AI activity** and its **Undo** are hidden while it is off, so undo first what you don't want to keep. Expenses and receipts stay. The connections return when the binding to the same namespace is restored, except those that went unused for 90 days.

**Going back to an older version.** Once a server has the `AiLedger` class, it can't be rolled back to an earlier version, because Cloudflare [doesn't allow a rollback](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/#bindings) past the deploy that created it. A copy set up with `npm run setup` gets the class only once the AI connection has been turned on. With the repo's own `wrangler.toml`, the first deploy of this version creates it, with or without the AI connection. A revert has to keep the `AiLedger` export in `workers/api/src/worker.ts`, and its binding and `[[migrations]]` entry in `workers/api/wrangler.toml` must stay as they are.

## [1.14.0] - 2026-12-22

### Added

- Add a receipt by photo, image or PDF and save it as an expense. With automatic reading on, the form is filled in for you to check. A receipt in a currency none of your panels use gets an estimate at the exchange rate for its date, clearly marked.
- Attach receipts to expenses you already have. If a receipt that was read matches one, Pancakemaker offers to attach it instead of adding a duplicate.
- **Receipts to review** keeps receipts that aren't with an expense yet. Receipts added offline upload when you're back online.
- Reading receipts automatically is off until you turn it on, and sends the receipt files to Anthropic. Attaching works without it.
- Self-hosted copies can turn on receipts with `npm run setup -- --with-receipts`, and automatic reading with `--with-scanning` and your own Anthropic key.
- The app asks before you remove the first charge of a recurring series, because that stops the charges after it.
- Adding an expense to a month that isn't shown now says so, with **Undo**.

### Changed

- Amounts are read strictly. `1,250.00` works everywhere, and an unclear amount such as `4,50` asks for a correction instead of becoming 450.
- Yen and won show without decimals.
- Text fields hold up to 500 characters, so every change can sync.
- There is a limit on how many unused sign-in codes an email address can have. If you reach it, use a code you already have or try again in 15 minutes.

### Fixed

- Every device shows the same expenses after you delete a category or panel, change a panel's settings, or edit or delete one charge of a recurring series.
- Tags and starter panels reach your other devices, including tags you added before signing in for the first time.
- Restoring a backup brings back charges that were deleted with their category or panel.
- Panel and category totals convert mixed currencies instead of adding the numbers together.
- Duplicating a recurring charge adds one expense for today instead of starting a second series.
- One-time expenses no longer go to a monthly or annual panel, where they would repeat.
- Forms start in their first field instead of on the close button. **Add Expense** stays open until the expense is saved and tells you if it couldn't be.
- **Delete Panel** counts the expenses of every month and names the panel they move to.
- "Today" follows your local date instead of UTC.
- Self-hosted setup uses the right addresses after you switch Cloudflare accounts or your `workers.dev` address changes.

## [1.13.0] - 2026-12-17

### Added

- Run your own Pancakemaker on your own Cloudflare account. `npm run setup` creates and deploys everything and prints your first sign-in link, `npm run doctor` checks an install, and `npm run sign-in-link` signs in a family member. The self-hosting guide (`SELF_HOSTING.md`) includes a prompt you can give an AI agent to do the setup for you.
- Add a device from **Settings → Add a device**, which shows a code that lasts 15 minutes. On the new device, choose **I have a code from another device** on the sign-in screen. No email needed.
- Email sign-in is optional on self-hosted servers, and the sender address is configurable. Servers without email point you to a code from another device.
- Devices stay signed in while you use them. Sign-ins last 90 days and renew automatically, so a device you open at least once every 90 days stays signed in.
- A device whose sign-in has expired shows **Signed out** with **Sign in again** instead of retrying sync. Changes you make meanwhile stay on the device and sync after you sign back in, the sign-in screen fills in your email, and other open tabs update too.

### Changed

- The README covers current features and how to run your own copy.
- Deploys apply database migrations before publishing the API.

### Fixed

- Sign-in codes lock after five wrong guesses, including guesses sent at the same time.
- A sign-in that fails partway, such as a refused switch to another account with unsynced changes, keeps the sign-in the device had before instead of signing it out.

## [1.12.0] - 2026-12-13

### Added

- Answer **Would you buy it again?** with Yes, Maybe, or No. Category views show how your reviewed spending breaks down and let you open the purchases behind each answer.
- Add planned or actual use counts to see cost per use. Edit a rough total or log one use with **+1**. Recurring charges each have their own counts.
- Explore purchase reviews and cost per use with sample expenses in the Chaos Goblin and Gym Bro demos.

### Fixed

- Devices upgrading from an older version recover purchase reviews they skipped while syncing.
- The mobile add-expense button sits above the tab bar in category and panel views.

## [1.11.0] - 2026-12-13

### Added

- Tap a layer of the Pancake Stack to see its share of spending, compare it with the previous month, and open its expenses. The stack adapts to the screen and respects reduced-motion preferences.
- Search your expense history from the header and jump straight to a matching expense. Quick capture shows the destination before saving and has a visible **Save** button.
- A shared expense editor opens from the dashboard, ledgers, Lenses, and Monthly Review. Edit, move, duplicate, or remove expenses with Undo.
- Base Currency saves a reporting preference on this device. Settings groups import, export, and backups in one Data section.

### Changed

- The dashboard puts upcoming renewals and recent expenses near the top. Monthly Review opens from Your Stack and includes spending insights and a recurring versus one-off breakdown.
- Monthly Review and Yearly Review share a layout and a Personal or Business filter. Tap a month in Yearly Review to explore its activity calendar and open that month’s review.

### Fixed

- The selected month follows you between the dashboard, ledgers, expense details, and reviews. **This month** returns you to the current period.
- Current-period comparisons use the corresponding dates in the previous month or year.

## [1.10.1] - 2026-12-13

### Fixed

- The installed app's update banner stays above the mobile tab bar so the **Update** button stays visible and tappable.

## [1.10.0] - 2026-12-13

### Added

- Monthly review shows the biggest category changes and the expenses behind them. It compares the current month with the same portion of the previous month.
- Import expenses from Settings using your own AI. Reuse CSV mappings, paste draft transactions, review possible duplicates, and undo an entire batch. Pancakemaker applies CSV mappings on your device.
- Share a trip recap from a Lens as text or a downloadable PNG. Preview the totals and choose whether to include daily totals and the largest expense amount.
- The site now includes an AI assistance guide and `/llms.txt`.

### Changed

- CSV and Tax Envelope exports protect formula-like expense descriptions when opened in a spreadsheet.

## [1.9.0] - 2026-11-27

### Added

- Deleting a generated recurring month asks "This month" or "This & future"; the second ends the series there and syncs the stop to your other devices.
- Deleting an expense happens in one tap with an Undo toast (or press `u` on desktop), including undoing "This & future".
- Renewal Radar: a dashboard "Coming Up" card and an Upcoming page list what your recurring expenses will charge next, flag price increases, and warn before annual bills.
- Spending Pace compares your month with your normal month ("Day 14: $212 under your normal") and no longer projects rent paid on the 1st across the whole month.
- Quick capture learns your usual categories (`4.50 coffee` logs as Meals without `#meals`), offers one-tap chips for expenses you log often, works on phones from the + button, and has a "Log expense" home-screen shortcut. QuickAdd remembers your last category.
- Backup & Restore: download a full `.pancake` backup and restore it on any device; it merges with what's there and keeps recurring history.
- Lenses: add `+tags` (e.g. `45 ramen +japan-trip`) to see what a trip or project really cost across categories and months.
- Exports take a date range and include tags, plus a tax envelope CSV of Business expenses and Personal ones tagged `+deductible`, totalled per category.
- Year in Pancakes: a year view with a 12-month strip, daily heatmap, no-spend streaks, top categories and the change on last year.
- Remove a tag from an expense with the ✕ on its chip, with Undo.

### Fixed

- A deleted recurring month no longer comes back on the next app load, and editing this month's price carries forward to future months.
- A recurring expense dated the 29th–31st no longer stops the app from starting; month-end series land on the last day of shorter months instead of skipping February.
- Stopping a series on one device now removes its later months on your other devices too.
- Totals no longer add amounts that have no exchange rate as if they were your base currency; they're left out and noted.

### Changed

- Added the ideation write-up behind this release (`docs/ideation/`), formatted with Prettier.

## [1.8.1] - 2026-10-20

### Fixed

- Signing in on a device that had custom categories or panels but no expenses no longer deletes them; unsynced changes are kept and uploaded.
- A new account's default categories and panels now sync on first sign-in, so expenses logged afterwards reach your other devices.
- Signing in on a second device that already has its own data now merges it into your account instead of duplicating the Personal and Business routes. Categories, panels and tags with the same name are combined, and only what the account lacks is uploaded.
- Changes from another device are no longer skipped when this device also has changes to upload, and accounts with more than 1,000 changes now sync completely onto a new device.
- Devices with more than 500 unsynced changes can sync again; before, every upload was rejected.
- Expenses no longer go missing on other devices when they arrive before the category they belong to.
- Signing in to a different account no longer copies the previous account's data into it. The device starts fresh, or, if it still has unsynced changes from the previous account, asks you to sign in to that account first so nothing is lost.
- Devices without expenses no longer wipe and re-download their data on every sync.
- Magic-link sign-in no longer fails when two sign-ins for a new email arrive at the same moment, and the sign-in page sends its verification once.
- When an account already has duplicate routes, the app consistently shows the same one.

### Changed

- After updating, each device re-downloads its sync history once, which repairs anything earlier sync bugs made it miss.
- Deploys now publish the web app only after the API is live.

## [1.8.0] - 2026-06-30

### Added

- Desktop keyboard shortcuts — a vim-style layer for navigating and editing without the mouse (desktop only; every shortcut stands down while you're typing in a field or a dialog/palette is open). Press `?` any time for the full cheatsheet.
  - Cursor navigation: `j` / `k` to move down / up a list, `g g` / `G` to jump to the first / last item, `Enter` or `o` to open the cursored item, `d` to delete an expense, `y y` to duplicate it.
  - Go-to jumps: `g d` Dashboard, `g p` Personal, `g b` Business, `g s` Settings.
  - Fast capture: `a` opens Quick Add; `:` opens a one-line capture bar to type an expense.
  - Command palette (`⌘K` / `Ctrl-K`): jump to any view, add an expense, export CSV/JSON, open the cheatsheet, find a recent expense, or sync.
  - Hint mode (`f`): overlays letter badges on the visible nav links, cards, expense rows, and action buttons — type a badge to jump straight to it.
  - Month scrub: `[` / `]` move the current view to the previous / next month.

## [1.7.2] - 2026-04-27

### Fixed

- Cross-route expense orphans — Dashboard QuickAdd no longer lets you accidentally pair a Business category with a Personal panel (or vice versa); the panel now derives automatically from the selected category's route. Existing orphaned expenses (e.g. a Business → Travel expense that showed $0 on the category page but appeared in the detail view as "Unknown Panel") are healed automatically on app load. Subtle p/b markers in the Dashboard category dropdown disambiguate same-named categories across routes.

## [1.7.1] - 2026-03-31

### Fixed

- Sync indicator stuck on "Syncing" forever — circuit breaker now shows "Sync error" after 3 failures, manual retry bypasses it, and periodic retry with exponential backoff keeps sync alive

### Changed

- Upgrade GitHub Actions to v5 and Node.js 22

## [1.7.0] - 2026-03-24

### Added

- Mobile decimal keyboard for amount input — QuickAdd now uses `inputMode="decimal"` for a cleaner numpad without spinner arrows
- One-click expense duplicate — copy any expense with the same category, amount, currency, and description, dated to today

### Changed

- Update README.md

## [1.6.1] - 2026-02-28

### Fixed

- Sync status stuck at "Local" after page reload for authenticated users — SyncContext now reads the engine's actual initial status instead of hardcoding "local"
- Auto-sync on app startup when authenticated — engine now fires an initial sync in start() when a JWT token is present

## [1.6.0] - 2026-02-28

### Fixed

- Reduce dashboard DB queries from 8+ to 2 — derive all stats from current + previous month expenses to prevent iOS Safari WASM JIT crash
- Simplify sync engine — remove interval timer, focus handler, and delayed start; sync now only fires after login or CRUD operations

## [1.5.8] - 2026-02-28

### Fixed

- Batch sync pull with yields to prevent iOS Safari WASM JIT crash — process entries in groups of 20 with main-thread yields between batches
- Remove reactive sync triggers from all write paths — sync now fires via 5-min interval, focus event, manual button, or after auth login
- Delay initial sync by 3 seconds to let the app render first
- Detect crash loops (restart within 60s) and defer sync to next interval
- Circuit breaker: disable sync after 3 consecutive failures

## [1.5.7] - 2026-02-28

### Reverted

- Revert all changes from v1.5.2–v1.5.6 (iOS PWA crash fixes) — introduced regressions in regular browser mode

## [1.5.1] - 2026-02-28

### Fixed

- Eliminate PWA white flash, crashes, and sync pressure — switch to prompt-based SW updates, remove hard reload from sync, add focus sync cooldown, prune sync_log, add WASM init retry
- Prevent SparkBars overflow on small screens

## [1.5.0] - 2026-02-28

### Added

- Month navigation with MonthPicker on dashboard
- Month-over-month comparison badge on total spending
- Spending Pace card with projected month-end total and daily average
- Category Trend sparklines with 6-month history and trend arrows
- Monthly Burn Rate card with one-time, monthly, and annual breakdown
- Daily Spending sparkbar chart
- Smart Insights with category deltas, no-spend day count, and biggest spending day
- Year-to-Date summary card with 12-month sparkbars and highest/lightest month
- Biggest Pancake card highlighting the largest expense of the month
- Recent Expenses list with category colors and panel links
- Quick Add expense from dashboard via floating button (mobile) and header button (desktop)
- Multi-currency conversion for all dashboard aggregations
- iOS PWA home screen icon support with generated PNG icons

### Fixed

- Multi-currency totals now correctly convert per-expense before summing
- Race condition guard prevents stale data when navigating months rapidly
- No-spend day count excludes future days in the current month
- Biggest expense scoped to selected month instead of last 10 globally

## [1.4.1] - 2026-02-27

### Fixed

- Remove non-functional recurring toggle from QuickAdd (generator uses panel-level recurrence, not expense-level)

## [1.4.0] - 2026-02-27

### Added

- Trigger sync immediately after expense writes instead of waiting for next poll
- Show pending status immediately after local changes for instant feedback
- Auto-refresh UI when remote sync data arrives (event-driven, no page reload)

### Fixed

- Improve sync reliability with per-table version tracking and granular notifications
- Suppress loading flash on background sync refreshes (only show spinner on navigation)
- Add missing sync triggers to QuickAdd expense handler in RouteView

## [1.3.0] - 2026-02-27

### Added

- Display app version at bottom of Settings page
- "Open Mail App" button on login code entry screen for iOS/Android
- Inline click-to-edit for expense descriptions (Enter/blur saves, Escape cancels)
- "add note" placeholder for expenses without descriptions
- "Stack your expenses. Keep your data." tagline on login page and PWA manifest
- Demo page with 7 viral spending personas at demo.pancakemaker.com
- Subdomain routing for demo.pancakemaker.com

### Changed

- Updated README with tagline, demo link, and reordered features
- Added prettier check requirement before pushing to CLAUDE.md
- Exposed app version via Vite define for build-time injection

## [1.2.0] - 2026-02-27

### Added

- 6-digit verification code for PWA auth — users on iOS can now authenticate entirely within the installed app instead of being redirected to Safari via magic link
- `POST /auth/verify-code` API endpoint with shared verification logic
- Code input UI in Login screen with auto-advance, paste support, and post-auth sync

## [1.1.1] - 2026-02-26

### Fixed

- Reconcile local IDs with server after auth for cross-device sync

## [1.0.0] - 2026-02-26

### Added

- Offline-first expense tracking with in-browser SQLite (wa-sqlite + IndexedDB)
- Dual personal and business expense routes with independent categories and panels
- Color-coded categories with full CRUD and reassign/cascade delete
- Panels with monthly/annual recurrence and archive support
- Recurring expense templates with auto-generation
- Multi-currency tracking with daily exchange rates from Frankfurter API
- Cloud sync via Cloudflare Workers + D1 with magic link authentication
- CSV and JSON export for all expenses
- PWA with offline support and installability
- Dashboard with monthly pancake stack visualization
- SEO meta tags, Open Graph, and Twitter Card support
- OG image with pancake-themed design
- CI pipeline with build, test, and format checks
- CD pipeline triggered by version tags for Cloudflare deployment
- `/release` slash command for semver bumps with changelog generation
- Branch protection requiring CI to pass
- MIT license, README with contributing and self-hosting docs
