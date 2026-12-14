# pancakemaker

_Stack your expenses. Keep your data._

Pancakemaker is an open-source expense tracker for personal and business spending. It works offline and stores your ledger in your browser. Install it on mobile or desktop as a PWA, and turn on cloud sync with email sign-in if you want to use the same ledger on multiple devices.

[Open Pancakemaker](https://pancakemaker.com/) · [Try the demo](https://demo.pancakemaker.com/) · [Read the changelog](CHANGELOG.md)

The demo has seven sample personas. Choose **Chaos Goblin** or **Gym Bro** and select **Explore purchase reviews** to try the category breakdown and cost per use with sample expenses.

## Features

### Track and organize expenses

- **Personal and business ledgers.** Keep categories and panels separate, track expenses in multiple currencies, and choose a base currency for reports. Panels can group daily spending, trips, projects, or recurring bills.
- **Quick capture and search.** Use the **+** button on mobile or press `:` on desktop. Quick capture remembers categories for things you buy often. Search expenses from the header, or use the command palette with `⌘K` or `Ctrl+K`. Press `?` on desktop for the shortcut guide.
- **Expense details and Undo.** Open an expense from a ledger, the dashboard, a Lens, or Monthly Review. Edit or move it, duplicate it for today, or remove it with Undo.
- **Recurring expenses and renewals.** Set up monthly or annual charges. **Upcoming** shows renewal dates and price changes. Remove a single charge or stop the series from that charge forward.

### Understand what you spent

- **Pancake Stack and spending pace.** Tap a layer to see its share of spending, compare it with the previous month, or open the expenses behind it. Spending pace compares the current month with your usual month.
- **Monthly and yearly reviews.** See which categories changed, open the transactions behind those changes, and compare recurring and one-off spending. Yearly Review includes a daily activity calendar and links back to each month.
- **Purchase satisfaction and cost per use.** Open an expense and answer **Would you buy it again?** with **Yes**, **Maybe**, or **No**. Category views show how much spending you reviewed and let you filter by answer. You can also enter planned and actual use counts or tap **+1** to update the cost per use.
- **Lenses and trip recaps.** Add a tag like `+japan-trip` to track related expenses across categories and months. Share a Lens recap as text or download it as a PNG.

### Import, export, and back up your ledger

- **Import with your own AI.** Preview transactions, check possible duplicates, and choose which expenses to import. Save CSV mappings for later and undo an import as a batch.
- **Export records.** Download CSV or JSON for a date range, or export a Tax Envelope containing business expenses and personal expenses tagged `+deductible`.
- **Back up and restore.** Download a full `.pancake` backup, including recurring history and purchase reviews. Restore it on another device or merge it into an existing ledger.

## Tech Stack

| Layer              | Technology                                           |
| ------------------ | ---------------------------------------------------- |
| Frontend           | React 19, React Router v7, Tailwind CSS v4, Recharts |
| Database (browser) | wa-sqlite with IndexedDB persistence                 |
| Backend            | Cloudflare Workers, Hono.js, Cloudflare D1           |
| Shared             | TypeScript, Zod validation schemas                   |
| Build              | Turborepo (npm workspaces), Vite, Vitest             |
| Auth               | Magic link emails via Resend                         |

## Project Structure

```
pancakemaker/
├── apps/
│   └── web/              # React PWA frontend
│       └── src/
│           ├── components/   # Reusable UI (Button, Card, Modal, Badge, etc.)
│           ├── db/           # SQLite queries, migrations, database interface
│           ├── hooks/        # React hooks (useExpenses, useCategories, usePanels)
│           ├── sync/         # Sync engine, API client, SyncContext
│           ├── views/        # Page components (Dashboard, RouteView, Settings)
│           └── lib/          # Utilities (export, formatting)
├── workers/
│   └── api/              # Cloudflare Worker backend
│       └── src/
│           ├── index.ts      # Hono routes (auth, sync, currency)
│           └── middleware/    # JWT auth middleware
├── packages/
│   └── shared/           # Shared types, Zod schemas, constants
├── turbo.json
└── package.json
```

## Prerequisites

- Node.js 22, the version used in CI
- npm 10 or later

For cloud sync and self-hosting the backend:

- A [Cloudflare](https://dash.cloudflare.com/) account (free tier works)
- A [Resend](https://resend.com/) account for magic link emails

## Getting Started

### 1. Clone and install

```bash
git clone https://github.com/momentmaker/pancakemaker.git
cd pancakemaker
npm install
```

### 2. Build shared packages

```bash
npm run build
```

### 3. Start development servers

```bash
npm run dev
```

This starts both the Vite dev server (frontend at `http://localhost:5173`) and the Wrangler dev server (API at `http://localhost:8787`).

The frontend works fully offline without the API — sync features require the backend.

### 4. Run tests

```bash
npm run test
```

## Self-Hosting

### Frontend only (no sync)

The frontend is a static PWA. Build and deploy to any static host:

```bash
npm run build
```

The output is in `apps/web/dist/`. Deploy to Cloudflare Pages, Netlify, Vercel, or serve with any static file server.

Without the API, the app works entirely locally — all data stays in the browser's IndexedDB.

### Full stack (with sync)

#### 1. Create a Cloudflare D1 database

```bash
cd workers/api
npx wrangler d1 create pancakemaker
```

Update `wrangler.toml` with the returned `database_id`.

#### 2. Run D1 migrations

```bash
npx wrangler d1 migrations apply pancakemaker
```

#### 3. Set secrets

```bash
npx wrangler secret put JWT_SECRET
npx wrangler secret put RESEND_API_KEY
```

#### 4. Configure production vars

In `wrangler.toml`, update for production:

```toml
[vars]
ENVIRONMENT = "production"
APP_URL = "https://your-frontend-domain.com"
```

#### 5. Deploy the worker

```bash
npx wrangler deploy
```

#### 6. Point the frontend at your API

Set `VITE_API_URL` to your deployed Worker URL before building the frontend.

## Contributing

### Development workflow

1. Fork the repo and create a feature branch
2. Install dependencies: `npm install`
3. Build once to compile shared types: `npm run build`
4. Start dev servers: `npm run dev`
5. Make changes, write tests
6. Run the full test suite: `npm run test`
7. Format code: `npm run format`
8. Commit with a clear message explaining "why"
9. Open a pull request

### Code style

- **Formatting** — Prettier with single quotes, no semicolons, trailing commas. Run `npm run format` before committing
- **TypeScript** — Strict mode. No `any` without justification. Prefer `unknown` over `any`
- **Testing** — Vitest with BDD-style comments (`#given`, `#when`, `#then`). Test behavior, not implementation
- **Naming** — PascalCase for types/components, camelCase for functions/variables, kebab-case for files

### Database migrations

Migrations are versioned and **immutable once applied**. The browser records applied version numbers in `schema_migrations` and skips them on subsequent loads.

- **Never** modify an existing migration
- **Always** add a new migration with the next version number
- Use `IF NOT EXISTS` / `IF EXISTS` for idempotency where possible
- Test that queries work against the migrated schema (FK constraints validate at statement preparation time with `PRAGMA foreign_keys=ON`)

### Architecture guidelines

- Composition over inheritance
- Single responsibility per function
- Explicit data flow — no singletons or global state
- Test-driven when possible — write the test first
- Match existing patterns — find 3 similar examples in the codebase before implementing

### Running specific workspace tests

```bash
npm run test -w @pancakemaker/web
npm run test -w @pancakemaker/api
npm run test -w @pancakemaker/shared
```

## License

[MIT](LICENSE)
