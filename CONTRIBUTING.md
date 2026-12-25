# Contributing to Pancakemaker

Thanks for helping. For bugs and ideas, [open an issue](https://github.com/momentmaker/pancakemaker/issues/new/choose). The rest of this page is for working on the code.

## Get started

You need:

- Node.js 22.12 or later. CI uses Node 22
- npm 10 or later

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

## What it’s built with

| Layer              | Technology                                                            |
| ------------------ | --------------------------------------------------------------------- |
| Frontend           | React 19, React Router v7, Tailwind CSS v4, Recharts                  |
| Database (browser) | wa-sqlite with IndexedDB persistence                                  |
| Backend            | Cloudflare Workers, Hono.js, Cloudflare D1                            |
| Shared             | TypeScript, Zod validation schemas                                    |
| Build              | Turborepo (npm workspaces), Vite, Vitest                              |
| Auth               | Device codes and sign-in links; optional magic link emails via Resend |

## Project structure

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

## Workflow

1. Fork the repo and create a feature branch
2. Make changes and write tests
3. Run the full test suite: `npm run test`
4. Format code: `npm run format`
5. Commit with a clear message explaining "why"
6. Open a pull request

## Code style

- **Formatting:** Prettier with single quotes, no semicolons and trailing commas. Run `npm run format` before committing.
- **TypeScript:** strict mode. No `any` without justification. Prefer `unknown` over `any`.
- **Testing:** Vitest with BDD-style comments (`#given`, `#when`, `#then`). Test behavior, not implementation.
- **Naming:** PascalCase for types and components, camelCase for functions and variables, kebab-case for files.

## Database migrations

The browser database and the D1 database each have versioned migrations that are **immutable once applied**.

- **Never** modify an existing migration
- **Always** add a new migration with the next version number
- Use `IF NOT EXISTS` / `IF EXISTS` for idempotency where possible
- Test that queries work against the migrated schema (FK constraints validate at statement preparation time with `PRAGMA foreign_keys=ON`)

## Architecture guidelines

- Composition over inheritance
- Single responsibility per function
- Explicit data flow, with no singletons or global state
- Test-driven when possible: write the test first
- Match existing patterns: find 3 similar examples in the codebase before implementing
