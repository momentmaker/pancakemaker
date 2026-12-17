# Self-Hosting Pancakemaker on Your Own Cloudflare Account

## Problem

Pancakemaker is open source, but a fork can't be deployed today, and the people most likely to want their own copy are privacy-minded users who may not be developers.

Four things block a fork:

1. **Email sender is hardcoded.** `workers/api/src/lib/resend.ts` sends from `noreply@pancakemaker.com`. Resend rejects that for anyone who doesn't own the domain, so magic links never arrive. Email is also the only way to sign in, which means a self-hoster needs a domain and a Resend account before sync works at all.
2. **Worker config is pancakemaker.com's.** `workers/api/wrangler.toml` holds the production D1 `database_id`, the `api.pancakemaker.com` custom domain and the production `APP_URL`. `wrangler deploy` fails on any other account.
3. **Deploy workflow is pancakemaker.com's.** `.github/workflows/deploy.yml` hardcodes `VITE_API_URL` and the Pages project name.
4. **Setup is manual and outdated.** The README's self-hosting steps tell people to edit the production `wrangler.toml` and run several wrangler commands in a specific order. Nothing checks that the result works.

Two weaknesses in sign-in matter more once codes become a primary way in. `/auth/verify-code` has no attempt limit, so a 6-digit code can be guessed for 15 minutes. Codes come from `Math.random()`.

## Audience and Goals

The main audience is privacy-minded people who want their own sync server for themselves or their family. Many aren't developers and will use an AI coding agent to do the setup.

- A self-hoster can go from nothing to a working, synced Pancakemaker with one command, or by pasting one prompt into an AI agent.
- No domain or email provider is required.
- Updating is `git pull && npm install && npm run setup`.
- A failed or half-finished setup can be diagnosed with one command that names the fix.
- Production at pancakemaker.com keeps working, with one deliberate change to its deploy pipeline (applying D1 migrations).

## Approach

Three PRs, each shippable on its own:

- **PR 1: sign-in without email.** Email becomes optional. Signed-in devices can add a new device with a short-lived code. Codes are generated securely and lock after 5 wrong guesses. Ships to pancakemaker.com too.
- **PR 2: the `packages/selfhost` CLI.** `npm run setup`, `npm run doctor` and `npm run sign-in-link`. Self-hoster settings live in gitignored files, so production config is never touched and `git pull` never conflicts.
- **PR 3: docs and the AI path.** A restructured README, `SELF_HOSTING.md` with a runbook for AI agents, a `/self-host` Claude Code command and an `llms.txt` entry.

Rejected alternatives:

- **AI agent only, no script.** Each agent would improvise different wrangler commands, which makes setups irreproducible and hard to support. The script is the source of truth; the agent installs prerequisites, handles login and reads errors.
- **Bash script.** Untestable, fragile and unavailable on Windows, which many non-developers use.
- **Cloudflare API with an API token.** Creating a scoped token by hand is a real hurdle. `wrangler login` is a browser click.
- **Email required, with guided domain and Resend setup.** No app changes, but a domain and DNS records are the biggest hurdle for this audience.
- **Command-line sign-in links only.** No app changes, but every new phone or laptop would need the terminal or an agent again.
- **Fork plus GitHub Actions auto-deploy.** Needs a GitHub account, a stored API token and settings in the repo or GitHub variables. Possible later as an optional extra.
- **Deploy to Cloudflare button.** Not possible today: it supports Workers only (not Pages), and it can't build a Worker that depends on the `@pancakemaker/shared` workspace package. Becomes possible if the frontend and API move into one Worker with static assets, which is a separate project.

## Design: PR 1, Sign-In Without Email

### Shared code generation

`packages/shared` gains `generateAuthCode(): string`, a 6-digit, zero-padded code from `crypto.getRandomValues` using rejection sampling so every code is equally likely. `globalThis.crypto` exists in Workers and in Node 22, so the server and the PR 2 CLI share one implementation.

### Server: `workers/api`

**`lib/auth-code.ts`** holds `createAuthToken(db, email, expiryMinutes)`. It inserts an `auth_tokens` row with a `crypto.randomUUID()` token and a `generateAuthCode()` code, and returns `{ token, code, expiresAt }`. `/auth/magic-link` and `/auth/device-code` both use it.

**`POST /auth/magic-link`**

- If `RESEND_API_KEY` is not set, it returns `503 { error: 'Email sign-in is not set up on this server', code: 'email_not_configured' }` before creating a token.
- The sender comes from a new `EMAIL_FROM` variable. There's no default in code, because a default is what breaks forks today. If `RESEND_API_KEY` is set and `EMAIL_FROM` is not, it returns `500` with an error naming the missing variable.
- `workers/api/wrangler.toml` gains `EMAIL_FROM = "pancakemaker <noreply@pancakemaker.com>"`, so production sends exactly as before.
- `Bindings` gains `EMAIL_FROM?: string`, and `RESEND_API_KEY` becomes optional.

**`POST /auth/device-code`** (behind `requireAuth`)

- Looks up the user's email from `userId`. If the user doesn't exist, it returns `404`.
- Creates a token with the same 15-minute expiry as email codes.
- Returns `{ email, code, expiresAt }`. It doesn't return the link token, so the code is the only credential shown on screen.
- The new device signs in through the existing `/auth/verify-code`, unchanged apart from the attempt limit below.

**Attempt limit on `/auth/verify-code`**

- Migration `0003_auth_code_attempts.sql`: `ALTER TABLE auth_tokens ADD COLUMN failed_attempts INTEGER NOT NULL DEFAULT 0;`
- Every attempt is counted before the code is checked: every unused, unexpired token for that email gets `failed_attempts = failed_attempts + 1`, whether or not the guess turns out right. Counting first means requests sent at the same time can't slip past the limit, because each request's own count lands before its own check. Guesses spread across several outstanding codes still count against all of them.
- The lookup then only matches unused tokens with `failed_attempts <= 5`. It doesn't filter on expiry, so a matching expired code gets the existing "Token expired" message instead of "Invalid code".
- When no token matches: if the email has unused, unexpired tokens and none of them are still usable, the response is `401 { error: 'Too many attempts. Request a new code.' }`. Otherwise, including when the email has no outstanding tokens at all, it's `401 { error: 'Invalid code' }`.
- The column only adds a default value, so the currently deployed Worker keeps working after the migration runs. The new Worker needs the column, so the migration must run first; the deploy workflow and `npm run setup` both apply migrations before deploying.

### Frontend: `apps/web`

**`api-client.ts`**

- `requestMagicLink` passes the server's `code` field through on failure, so the caller can tell `email_not_configured` apart from other errors.
- New `createDeviceCode()` calls `POST /auth/device-code` through `apiRequest`.

**`Login.tsx`**

- On `email_not_configured`, it moves to the code screen with different text: "This server doesn't send email. On a device that's already signed in, open Settings → Add a device, then enter the code here." It also says that whoever set up the server can create a sign-in link.
- **Open Mail App** is hidden in that state.

**`AddDevicePanel`** (new component, rendered in Settings → Cloud Sync when signed in)

- An **Add a device** button requests a code and opens the panel inline.
- The panel shows the code in large monospace digits, a countdown ("Expires in 14:32") and the instruction "On the new device, choose Sign in, enter {email}, then this code."
- When the countdown reaches zero, the code is replaced with a **New code** button.
- Request failures show the error inline, with a retry.
- No QR code, so no new dependency.

### Deploy pipeline

`deploy.yml`'s `deploy-api` job runs `npx wrangler d1 migrations apply pancakemaker --remote` before `npx wrangler deploy`. Migrations have so far been applied by hand.

The `CLOUDFLARE_API_TOKEN` secret needs **D1: Edit** permission. Without it, the release stops at the migration step, before anything is deployed.

## Design: PR 2, the Self-Host CLI

### Package and commands

A new workspace package, `packages/selfhost`, written in TypeScript, built with `tsc` and tested with Vitest like the other packages. It has no runtime dependencies beyond Node built-ins and `@pancakemaker/shared`. It calls wrangler from the `workers/api` workspace.

Root `package.json` scripts build the package first, so they work right after `npm install`:

- `npm run setup` installs or upgrades.
- `npm run doctor` checks a deployment.
- `npm run sign-in-link -- you@example.com` creates a sign-in link. It isn't called `login` because `npm login` is a real npm command that signs in to the npm registry.

### Prompts and flags

Agents usually run commands without interactive input, so every prompt has a matching flag:

| Flag                     | Default                 | Purpose                                          |
| ------------------------ | ----------------------- | ------------------------------------------------ |
| `--email <address>`      | none (asked)            | Email for the first sign-in link                 |
| `--yes`                  | off                     | Never ask; fail with the missing flag instead    |
| `--account-id <id>`      | the only account        | Pick a Cloudflare account when there are several |
| `--worker-name <name>`   | `pancakemaker-api`      | Worker name                                      |
| `--database-name <name>` | `pancakemaker`          | D1 database name                                 |
| `--pages-project <name>` | `pancakemaker`          | Pages project name                               |
| `--app-url <url>`        | the Pages project's URL | Override, for a custom frontend domain           |
| `--api-url <url>`        | the Worker's URL        | Override, for a custom API domain                |
| `--with-email`           | off                     | Turn on email sign-in                            |
| `--email-from <address>` | none                    | Sender address when email is on                  |
| `--use-existing`         | off                     | Adopt same-named resources on a first install    |

The Resend key is never a flag, so it can't end up in shell history or an agent transcript. With `--with-email`, it's read from a hidden prompt or from the `RESEND_API_KEY` environment variable.

When input isn't interactive and a required value is missing, the command stops and names the flag it needs. With the defaults, `npm run setup -- --yes --email you@example.com` is a complete install.

### Settings files

Both files are gitignored and contain no secrets.

- **`.selfhost.json`** (repo root): `{ version: 1, accountId, workerName, databaseName, databaseId, pagesProject, appUrl, apiUrl, emailEnabled, emailFrom, setupComplete }`. `databaseId`, `appUrl` and `apiUrl` are filled in as setup learns them. `setupComplete` is set only when a run finishes; until then setup treats the install as a first install for its questions and the sign-in link. Values from flags override it and are saved back.
- **`workers/api/wrangler.selfhost.jsonc`**: generated from `.selfhost.json` on every run. It sets `name`, `main = "src/index.ts"`, `compatibility_date` (read from `wrangler.toml` so the two never drift), `vars` (`ENVIRONMENT`, `APP_URL`, and `EMAIL_FROM` when email is on) and the `DB` D1 binding with `migrations_dir = "migrations"`. It has no routes, so the Worker deploys to `*.workers.dev`. Every wrangler call passes `--config wrangler.selfhost.jsonc`.

### Wrangler wrapper

All wrangler calls go through one interface, `Wrangler`, that tests replace with a fake. The real implementation runs wrangler's own entry script (`wrangler/bin/wrangler.js`, resolved from `workers/api`) with `process.execPath`, so no shell is involved on any OS and arguments such as SQL keep their quoting. npm builds run the same way through `npm_execpath`. `CLOUDFLARE_ACCOUNT_ID` is set once an account is chosen.

- Worker and D1 commands run in `workers/api` with `--config wrangler.selfhost.jsonc`.
- Account-level commands (`whoami`, `login`, `d1 list`, `d1 create`, `pages …`) run in `apps/web`, which has no wrangler config, so neither the production `wrangler.toml` nor a Worker config can be picked up by mistake.
- Commands that may prompt, such as `login` and `deploy`, inherit stdin. Their stdout is shown to the user and also captured for parsing.

### Setup steps

Each step checks the real state first and only changes what's missing, so running setup again on a working install upgrades it and changes nothing else.

1. **Preflight.** Requires Node 22 or later. (The npm script has already built `@pancakemaker/shared` and the CLI.) All questions are asked here, before anything is created, so a non-interactive run with a missing value fails before it changes anything: the sign-in email on a first install, whether to turn on email sign-in on an interactive first install without `--yes`, and the sender address when email is being turned on. Right after login, before anything is created, setup checks whether the Worker already has `RESEND_API_KEY` and asks for the key only if it doesn't.
2. **Cloudflare login.** Runs `wrangler whoami --json`. If not logged in, it runs `wrangler login` when input is interactive. Otherwise it stops with "Run `npx wrangler login`, then run setup again."
3. **Account.** Uses `--account-id`, or the saved one, or the only account. With several accounts and no flag, it asks (or stops and names the flag).
4. **Pages project.** Finds the project with `pages project list --json`, or creates it with `pages project create <name> --production-branch main`. It reads the project's real `*.pages.dev` domain from the list, because Cloudflare adds a suffix when the name is taken. That domain, or `--app-url`, becomes `appUrl`.
5. **D1 database.** Finds the database with `d1 list --json` or creates it with `d1 create`, and saves its ID.

**Existing resources.** Unless `--use-existing` is given, setup stops when a Pages project, D1 database or Worker it's about to use already exists and isn't the one this install recorded: every resource on a first install, and on a re-run any name that differs from `.selfhost.json` (all of them if the account changed). The message names the resource and says: pass `--use-existing` if it's from an earlier run of `npm run setup`, or pick other names. As soon as the check passes, setup writes the account and names to `.selfhost.json`, before creating anything, so a re-run after a failure recognizes resources the failed run created. A new database, project or Worker name, or a different `--account-id`, starts a new, unfinished install: setup asks for the sign-in email again and prints a link, because a new database has no accounts yet. This keeps setup from deploying over an unrelated app, including pancakemaker.com itself when run in the maintainer's account, where the default names are the production names. A Worker's existence is checked with `secret list --name <worker>`: wrangler's "not found" means it doesn't exist, and any other failure stops setup.

6. **Write settings.** Writes `.selfhost.json` and `wrangler.selfhost.jsonc`.
7. **Migrations.** Runs `d1 migrations apply <database> --remote`.
8. **Deploy the Worker.** Runs `wrangler deploy` with the terminal fully handed over (stdin, stdout and stderr), so wrangler can ask a new account to register its `workers.dev` subdomain. The address comes from the deploy record wrangler writes to `WRANGLER_OUTPUT_FILE_PATH` (a temporary file); that address, or `--api-url`, becomes `apiUrl`. Without a terminal (agents), wrangler can't ask, so a failed deploy points to the account's `workers.dev` onboarding page.
9. **Secrets.** Reads `secret list --format json`. It generates and sets `JWT_SECRET` (32 random bytes, base64url) only if it's missing. Regenerating it would sign everyone out. When email is on and a Resend key was given (hidden prompt or `RESEND_API_KEY`), it sets `RESEND_API_KEY`. Secret values are passed through stdin, never as arguments.
10. **Frontend.** Builds the web app with `VITE_API_URL=<apiUrl>`, then runs `pages deploy apps/web/dist --project-name <name> --branch main`.
11. **Health check.** `GET <apiUrl>/health` and `GET <appUrl>` should return 200. A new `pages.dev` or `workers.dev` address can take a minute or more to start answering, so each is retried for about a minute. If one still fails, setup warns that new addresses can take a few minutes and suggests `npm run doctor`, but finishes and prints the sign-in link.
12. **Sign-in link.** Until an install has finished once, or whenever `--email` is given, it creates a sign-in link the same way `sign-in-link` does.
13. **Summary.** Marks the install finished (`setupComplete`) and prints the app URL, how to install it on a phone (open the URL, then Add to Home Screen), how to add devices (Settings → Add a device), how to add a family member (`npm run sign-in-link`) and how to update (`git pull && npm install && npm run setup`).

If a step fails, setup prints the step name, wrangler's error and a suggestion to run `npm run doctor`, then exits non-zero. Earlier steps don't need to be undone, because the next run picks up from the real state.

### `doctor`

Each check prints a pass or a failure with the fix. Any failure means a non-zero exit code, so an agent can loop until it's clean.

| Check                          | How                                                                               | Fix shown on failure                                                           |
| ------------------------------ | --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| Settings exist                 | `.selfhost.json` parses and has the required fields                               | Run `npm run setup`                                                            |
| Logged in to the right account | `whoami --json` includes `accountId`                                              | Run `npx wrangler login`                                                       |
| API is up                      | `GET <apiUrl>/health` returns 200                                                 | Run `npm run setup`                                                            |
| API accepts the app            | `OPTIONS` with `Origin: <appUrl>` returns `Access-Control-Allow-Origin: <appUrl>` | `APP_URL` is wrong: run `npm run setup` (with `--app-url` for a custom domain) |
| Migrations applied             | `d1 migrations list <database> --remote` reports none pending                     | Run `npm run setup`                                                            |
| Sign-in secret set             | `secret list` includes `JWT_SECRET`                                               | Run `npm run setup`                                                            |
| Email configured               | When email is on: `RESEND_API_KEY` is set and `EMAIL_FROM` is saved               | Run `npm run setup -- --with-email --email-from …`                             |
| Frontend is up                 | `GET <appUrl>` returns 200                                                        | Run `npm run setup`                                                            |
| Frontend uses this API         | The main script linked from `index.html` contains `apiUrl`                        | Run `npm run setup` to rebuild the frontend                                    |

### `sign-in-link`

- Validates the email with the same pattern the server uses.
- Creates a token and a `generateAuthCode()` code with a 60-minute expiry, longer than email's 15 minutes because conversations with an agent are slow.
- Inserts the row with `d1 execute <database> --remote --yes --json --command "…"`. Values are escaped by doubling single quotes. The email is validated first, and the token and code are generated, so no other characters can reach the SQL.
- Prints the link (`<appUrl>/auth/verify?token=…`) and the code.
- For a new email, signing in creates that person's account with their own ledger. This is how a family member joins a server without email.

### `.gitignore`

Adds `.selfhost.json` and `workers/api/wrangler.selfhost.jsonc`.

## Design: PR 3, Docs and the AI Path

### README

Reordered for self-hosters first and developers second:

1. Title, tagline, links, pitch and Features stay. The pitch gains one line: "Or run your own copy on your free Cloudflare account."
2. **Run your own Pancakemaker** (new, right after Features). It covers what you get (your own app address, sync server and database on your Cloudflare account), that email is optional, that the free plan covers personal and family use, and two ways in:
   - **Ask your AI agent**, with this prompt:
     ```
     Set up my own Pancakemaker on my Cloudflare account.
     Clone https://github.com/momentmaker/pancakemaker if it isn't already here,
     read SELF_HOSTING.md, and follow its "For AI agents" section.
     Ask me before installing anything or creating anything that costs money.
     ```
   - **Run three commands**: `git clone`, `npm install`, `npm run setup`.

   It links to `SELF_HOSTING.md` for everything else.

3. **Development** merges "Getting Started" and "Contributing". Its project structure is updated to include `packages/selfhost` and `apps/web/src/demo`.
4. Tech Stack and License stay.
5. The old manual "Self-Hosting" section is removed.

### `SELF_HOSTING.md`

1. **What this sets up.** Your ledger stays in your browser. The sync copy lives in your own D1 database. Nothing is sent to pancakemaker.com.
2. **What you need.** A free Cloudflare account, and either git and Node 22 or an AI coding agent that can install them. About 10 minutes.
3. **Set up.** The three commands, what setup asks, and what you have at the end.
4. **More devices and family.** Add a device from Settings. Add a family member with `npm run sign-in-link`. Each person has their own ledger.
5. **Updating.** `git pull && npm install && npm run setup`.
6. **Optional: email sign-in.** A domain, a Resend account, and `npm run setup -- --with-email --email-from …`.
7. **Optional: custom domain.** Add the domain to the Pages project (and optionally the Worker) in the Cloudflare dashboard, then run `npm run setup -- --app-url https://… [--api-url https://…]`.
8. **Cost and limits.** Free-plan limits for Workers, D1 and Pages, checked against Cloudflare's docs when the guide is written.
9. **Troubleshooting.** Start with `npm run doctor`, followed by a table of common failures and fixes.
10. **Removing it.** Delete the Worker, Pages project and D1 database in the Cloudflare dashboard, then delete `.selfhost.json`.
11. **For AI agents.** A numbered runbook:
    1. Check for git and Node 22 or later. If either is missing, ask before installing it with the user's package manager.
    2. Clone the repo if needed, then run `npm install`.
    3. Run `npx wrangler whoami`. If not logged in, run `npx wrangler login`. If your shell can't open a browser, ask the user to run it themselves.
    4. Ask the user exactly two things: the email they'll sign in with, and whether they want email sign-in (default no).
    5. Run `npm run setup -- --yes --email <email>`, adding `--account-id` if setup reports several accounts.
    6. Run `npm run doctor` and fix failures using its hints until it passes.
    7. Give the user the app URL, the sign-in link, how to install it on a phone and how to add devices.

    Hard rules:
    - Never edit `workers/api/wrangler.toml` or source files to make setup work. If setup fails in a way `doctor` doesn't explain, stop and show the user the error.
    - Never print or commit secrets.
    - Never run `npm login`.
    - Never create paid resources without asking.

### Other entry points

- **`.claude/commands/self-host.md`**, in the same style as `release.md`. It runs `git pull` when the repo already exists, then follows the runbook, so running it again upgrades.
- **`apps/web/public/llms.txt`** gains a Guides entry: "Self-hosting guide: run your own copy on Cloudflare."
- **No `AGENTS.md`.** Agents working on the code would read it too, and the prompt already points to the right file.

## Testing

### PR 1

API tests use `createTestD1`:

- `/auth/magic-link` returns 503 with `code: 'email_not_configured'` and creates no token when `RESEND_API_KEY` is unset.
- `/auth/magic-link` sends from `EMAIL_FROM` (with `fetch` stubbed).
- `/auth/magic-link` returns 500 naming `EMAIL_FROM` when the key is set and `EMAIL_FROM` isn't.
- `/auth/device-code` returns 401 without a token.
- A code from `/auth/device-code` signs in through `/auth/verify-code` as the same user.
- `/auth/verify-code` refuses the correct code after 5 wrong guesses.

Shared tests:

- `generateAuthCode` always returns 6 digits.

Web tests, following `Login.test.tsx`:

- The sign-in screen shows the no-email text and hides Open Mail App on `email_not_configured`.
- `AddDevicePanel` shows the code and the user's email.
- `AddDevicePanel` offers a new code after expiry.

### PR 2

Unit tests with a fake `WranglerRunner`:

- Config generation, including reading `compatibility_date` from `wrangler.toml`.
- Settings validation, and flags overriding saved values.
- Parsing `whoami`, `d1 list`, `pages project list`, `secret list` and the `workers.dev` URL in deploy output.
- Step selection: with everything already in place, a second run creates nothing and keeps `JWT_SECRET`.
- Missing required values fail with the flag name when input isn't interactive, before anything is created.
- A first install stops when a same-named Pages project, D1 database or Worker exists, unless `--use-existing` is given.
- SQL escaping in `sign-in-link`.
- Each doctor check's pass and failure cases.

Before merging, one manual end-to-end run on a real Cloudflare account using test names (for example `--worker-name pancakemaker-selfhost-test`). The run covers a fresh install, a second run (no changes), `doctor`, signing in with the printed link, Add a device on a second browser, and removing the test resources.

### PR 3

- Every command in the README and `SELF_HOSTING.md` is run during the PR 2 end-to-end test.
- `npx prettier --check .` passes.

## Rollout

- PR 1 ships in a normal release. The new deploy step applies migration `0003` before the Worker deploys. Check that `CLOUDFLARE_API_TOKEN` has D1: Edit before tagging.
- PR 2 and PR 3 don't change production.

## Out of Scope

- One Worker serving both frontend and API, and the Deploy to Cloudflare button it would enable.
- Cloudflare Email Service as an alternative to Resend.
- GitHub Actions auto-deploy for forks.
- `npm run teardown`.
- An email allowlist for servers with email turned on.
- Automated custom domain setup.
