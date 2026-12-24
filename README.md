# pancakemaker

_Stack your expenses. Keep your data._

Pancakemaker is an open-source expense tracker for personal and business spending. It works offline and stores your ledger in your browser. Install it on mobile or desktop as a PWA, and turn on cloud sync with email sign-in if you want to use the same ledger on multiple devices. Or run your own copy on your free Cloudflare account.

[Open Pancakemaker](https://pancakemaker.com/) · [Try the demo](https://demo.pancakemaker.com/) · [Read the changelog](CHANGELOG.md)

The demo has seven sample personas with two years of expenses each. Choose **See … in pancakes** for a look back at a persona's year, or open **Yearly review** to compare two years. **Chaos Goblin** and **Gym Bro** also have purchase reviews and cost per use to explore. Receipts, sync, the Tax Pack and connecting an AI are only in the app.

## Features

### Track and organize expenses

- **Personal and business ledgers.** Keep categories and panels separate, track expenses in multiple currencies, and choose a base currency for reports. Panels can group daily spending, trips, projects, or recurring bills.
- **Quick capture and search.** Use the **+** button on mobile or press `:` on desktop. Quick capture remembers categories for things you buy often. Search expenses from the header or by pressing `/`, or use the command palette with `⌘K` or `Ctrl+K`. Press `?` on desktop for the shortcut guide.
- **Expense details and Undo.** Open an expense from a ledger, the dashboard, a Lens, or Monthly Review. Edit or move it, duplicate it for today, or remove it with Undo.
- **Recurring expenses and renewals.** Set up monthly or annual charges. **Upcoming** shows renewal dates and price changes. Remove a single charge or stop the series from that charge forward.
- **Receipts.** Add a photo, image or PDF of a receipt, then save it as an expense or attach it to one you already have. No expense is added until you confirm it. Receipts need cloud sync. Automatic reading, which fills in the form for you to check, is off until you turn it on, because it sends receipt files to Anthropic.
- **Receipts by email.** Forward a receipt to `receipts@pancakemaker.com` from the address you sign in with, or share a photo or file through your phone's Mail app. It waits in **Receipts to review** until you confirm it. Self-hosted copies don't have this.
- **Connect your own AI.** Let an AI app such as Claude answer questions about your expenses and, if you allow it, add or change them and attach receipts. You can see and undo what it did in **AI activity**, and disconnect it at any time. It needs cloud sync, and the company that runs the AI can see what it reads. [How to connect an AI app](apps/web/public/ai-guide.md#connect-an-ai-app).

### Understand what you spent

- **Pancake Stack and spending pace.** Tap a layer to see its share of spending, compare it with the previous month, or open the expenses behind it. Spending pace compares the current month with your usual month.
- **Monthly and yearly reviews.** See which categories changed, open the transactions behind those changes, and compare recurring and one-off spending. Yearly Review compares any two years and shows why each category changed, which recurring charges cost more, and what the next year already costs. It includes a daily activity calendar and links back to each month.
- **Year in pancakes.** Look back at a year in a few playful cards, and share one as a picture. It leaves out amounts and the names of expenses unless you switch them on.
- **Purchase satisfaction and cost per use.** Open an expense and answer **Would you buy it again?** with **Yes**, **Maybe**, or **No**. Category views show how much spending you reviewed and let you filter by answer. You can also enter planned and actual use counts or tap **+1** to update the cost per use.
- **Lenses and trip recaps.** Add a tag like `+japan-trip` to track related expenses across categories and months. Share a Lens recap as text or download it as a PNG.

### Import, export, and back up your ledger

- **Import with your own AI.** Preview transactions, check possible duplicates, and choose which expenses to import. Save CSV mappings for later and undo an import as a batch.
- **Export records.** Download CSV or JSON for a date range.
- **Close the year.** See what is left before your taxes, such as missing receipts and possible duplicates, and settle it on one page.
- **Tax Pack.** Get one ZIP for your accountant or an AI, for any date range: your Business expenses, Personal ones tagged `+deductible`, every receipt file, and totals in your home currency with the exchange rates used. It names what's missing.
- **Back up and restore.** Download a full `.pancake` backup, including recurring history and purchase reviews. Backups include receipt details, not the receipt files. Restore it on another device or merge it into an existing ledger.

## Run your own Pancakemaker

You can run a private copy on your own free Cloudflare account, with your own app address, sync server and database. Nothing goes through pancakemaker.com, and you don't need a domain or an email service.

**Ask your AI agent.** Paste this into Claude Code, Codex, Cursor or a similar tool:

```
Set up my own Pancakemaker on my Cloudflare account.
Clone https://github.com/momentmaker/pancakemaker if it isn't already here,
read SELF_HOSTING.md, and follow its "For AI agents" section.
Ask me before installing anything or creating anything that costs money.
```

**Or run three commands.** You need git, Node 22.12 or later and a free Cloudflare account.

```bash
git clone https://github.com/momentmaker/pancakemaker.git
cd pancakemaker && npm install
npm run setup
```

Setup logs you in to Cloudflare in your browser, creates everything and prints a sign-in link. Run `npm run doctor` to check on it, and `git pull && npm install && npm run setup` to update. [SELF_HOSTING.md](SELF_HOSTING.md) covers adding devices and family members, email sign-in, receipts (`--with-receipts`), the AI connection (`--with-ai`), custom domains, costs and troubleshooting.

## Tech Stack

| Layer              | Technology                                                            |
| ------------------ | --------------------------------------------------------------------- |
| Frontend           | React 19, React Router v7, Tailwind CSS v4, Recharts                  |
| Database (browser) | wa-sqlite with IndexedDB persistence                                  |
| Backend            | Cloudflare Workers, Hono.js, Cloudflare D1                            |
| Shared             | TypeScript, Zod validation schemas                                    |
| Build              | Turborepo (npm workspaces), Vite, Vitest                              |
| Auth               | Device codes and sign-in links; optional magic link emails via Resend |

## Development

### Prerequisites

- Node.js 22.12 or later. CI uses Node 22
- npm 10 or later

### Get started

```bash
git clone https://github.com/momentmaker/pancakemaker.git
cd pancakemaker
npm install
npm run build
npm run dev
```

`npm run dev` starts the Vite dev server at `http://localhost:5173` and the Wrangler dev server at `http://localhost:8787`. The frontend works fully offline without the API; sync needs the backend.

Run the tests with `npm run test`, or one workspace at a time:

```bash
npm run test -w @pancakemaker/web
npm run test -w @pancakemaker/api
npm run test -w @pancakemaker/shared
npm run test -w @pancakemaker/ledger
npm run test -w @pancakemaker/selfhost
```

### Project structure

```
pancakemaker/
├── apps/
│   └── web/                  # React PWA frontend
│       ├── public/           # Icons, and guides for people and their AI
│       └── src/
│           ├── components/   # Reusable UI
│           ├── db/           # Browser database, backups, imports, renewals
│           ├── demo/         # Demo personas and sample data
│           ├── hooks/        # React hooks
│           ├── lib/          # Utilities (export, import, keyboard)
│           ├── styles/       # Theme
│           ├── sync/         # Sync engine, API client, SyncContext
│           └── views/        # Page components
├── workers/
│   └── api/                  # Cloudflare Worker backend
│       ├── migrations/       # D1 migrations
│       └── src/
│           ├── worker.ts     # Entry point: sign-in for AI apps, daily cleanup
│           ├── index.ts      # Hono app
│           ├── ai/           # AI connection: tools, ledger copy, batches, undo
│           ├── lib/          # JWT, email, sign-in codes, sync log, receipts
│           ├── middleware/   # JWT auth, sign-in limits
│           └── routes/       # auth, authorize, sync, receipts, ai
├── packages/
│   ├── ledger/               # SQLite queries, migrations and rules for expenses
│   ├── shared/               # Shared types, Zod schemas, constants, sign-in codes
│   └── selfhost/             # npm run setup, doctor and sign-in-link
├── docs/                     # Design docs and plans
├── CHANGELOG.md
├── SELF_HOSTING.md
├── turbo.json
└── package.json
```

### Workflow

1. Fork the repo and create a feature branch
2. Make changes and write tests
3. Run the full test suite: `npm run test`
4. Format code: `npm run format`
5. Commit with a clear message explaining "why"
6. Open a pull request

### Code style

- **Formatting:** Prettier with single quotes, no semicolons and trailing commas. Run `npm run format` before committing.
- **TypeScript:** strict mode. No `any` without justification. Prefer `unknown` over `any`.
- **Testing:** Vitest with BDD-style comments (`#given`, `#when`, `#then`). Test behavior, not implementation.
- **Naming:** PascalCase for types and components, camelCase for functions and variables, kebab-case for files.

### Database migrations

The browser database and the D1 database each have versioned migrations that are **immutable once applied**.

- **Never** modify an existing migration
- **Always** add a new migration with the next version number
- Use `IF NOT EXISTS` / `IF EXISTS` for idempotency where possible
- Test that queries work against the migrated schema (FK constraints validate at statement preparation time with `PRAGMA foreign_keys=ON`)

### Architecture guidelines

- Composition over inheritance
- Single responsibility per function
- Explicit data flow, with no singletons or global state
- Test-driven when possible: write the test first
- Match existing patterns: find 3 similar examples in the codebase before implementing

## License

[MIT](LICENSE)
