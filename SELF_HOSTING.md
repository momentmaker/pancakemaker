# Run Your Own Pancakemaker

This guide sets up a private copy of Pancakemaker on your own Cloudflare account: your own app address, your own sync server and your own database.

## What this sets up

- **Your ledger stays in your browser**, exactly as on pancakemaker.com. Pancakemaker works offline.
- **The sync copy lives in a D1 database on your Cloudflare account.** It's what lets your phone and laptop share one ledger.
- **Nothing is sent to pancakemaker.com.**
- **You don't need a domain or an email service.** You sign in with a link that setup prints, then add more devices from Settings.

## What you need

- A free [Cloudflare account](https://dash.cloudflare.com/sign-up).
- Either git and [Node 22](https://nodejs.org/), or an AI coding agent such as Claude Code, Codex or Cursor that can install them for you.
- About 10 minutes.

## Set up

**With an AI agent**, paste this:

```
Set up my own Pancakemaker on my Cloudflare account.
Clone https://github.com/momentmaker/pancakemaker if it isn't already here,
read SELF_HOSTING.md, and follow its "For AI agents" section.
Ask me before installing anything or creating anything that costs money.
```

**By hand:**

```bash
git clone https://github.com/momentmaker/pancakemaker.git
cd pancakemaker
npm install
npm run setup
```

Setup opens Cloudflare in your browser so you can log in. It asks for the email you'll sign in with, whether to turn on email sign-in (most people skip it) and whether to keep [receipts](#optional-receipts), then creates and deploys everything. This takes a few minutes. If your Cloudflare account is new, wrangler may ask you to pick a `workers.dev` subdomain during the deploy. At the end setup prints:

- your app address, for example `https://pancakemaker-1a2.pages.dev`
- a sign-in link and a code, valid for 60 minutes

Open the link and you're in.

## More devices and family members

- **Your phone or another computer:** on a device that's already signed in, open **Settings → Add a device**. On the new device, open **Settings → Sign in with email**, type your email, choose **I have a code from another device**, then enter the code.
- **Install it like an app:** open your app address in your phone's browser and choose **Add to Home Screen**.
- **A family member:** run `npm run sign-in-link -- their@email.com` and send them the link. They get their own separate ledger.
- **Staying signed in:** a device stays signed in as long as you open Pancakemaker on it at least once every 90 days.

## Updating

```bash
git pull
npm install
npm run setup
```

Setup keeps your settings in `.selfhost.json` and only changes what's new. Your data and sign-ins stay as they are.

## Check that everything works

```bash
npm run doctor
```

Doctor checks the API, the database, the sign-in secret and the app, plus receipt storage and the scanning key if you turned those on. It tells you how to fix anything that fails.

## Optional: email sign-in

Email sign-in lets people get codes by email instead of from a signed-in device. You need your own domain and a [Resend](https://resend.com/) account with that domain verified.

```bash
npm run setup -- --with-email --email-from "Pancakemaker <signin@yourdomain.com>"
```

Setup asks for your Resend API key without showing it, so the key doesn't end up in your shell history. If you use an AI agent, run this command yourself in your own terminal: agents can't answer hidden prompts.

## Optional: receipts

Receipts are stored in a private bucket on Cloudflare R2. R2 includes 10 GB a month for free, but you have to turn it on in the Cloudflare dashboard first, and Cloudflare may ask for a payment method.

```bash
npm run setup -- --with-receipts
```

To have receipts read automatically, use your own [Anthropic API key](https://platform.claude.com/). This also turns on receipts if they're off:

```bash
npm run setup -- --with-scanning
```

Setup asks for the key without showing it. If `ANTHROPIC_API_KEY` is already set in your shell, setup uses that instead of asking. If you use an AI agent, run this command yourself in your own terminal, and don't give the agent your key.

Each scan is billed to your Anthropic account, usually a fraction of a cent. In our test it averaged about $0.0007. Set a spending limit in the Anthropic Console. Each person also has to turn on reading in the app, on each device, before anything is sent from it.

Each person gets 100 scans a month and 1 GB of storage. Change that with `--scans-per-month` and `--receipt-storage-mb`. Removed files count until they’re erased after 30 days: live and removed files together can total twice the storage limit. The whole server also stops at 500 scans a day.

**To replace the key**, set `ANTHROPIC_API_KEY` while running setup with `--with-scanning`. A plain update keeps the stored key. In bash or zsh, run these one at a time in your own terminal. The first waits for you to paste the new key and press Enter, without showing it or saving it to your shell history:

```bash
read -rs ANTHROPIC_API_KEY && export ANTHROPIC_API_KEY
npm run setup -- --with-scanning
unset ANTHROPIC_API_KEY
```

**To stop automatic reading for everyone**, delete the `ANTHROPIC_API_KEY` secret in the Cloudflare dashboard (**Workers & Pages** → your Worker → **Settings** → **Variables and Secrets**), and delete the `receiptScanning` line from `.selfhost.json`.

**To turn receipts off**, delete the `receiptsBucket` and `receiptScanning` lines from `.selfhost.json` (keep it valid JSON), then run `npm run setup -- --yes`. The app hides receipts, but the files stay in the R2 bucket and your Anthropic key stays on the Worker, unused. To turn receipts back on, run `npm run setup -- --with-receipts --use-existing`. Add `--with-scanning` for automatic reading, and `--receipts-bucket` if you had chosen another bucket name. If you had changed the limits, pass `--scans-per-month` and `--receipt-storage-mb` again too.

## Optional: your own domain

1. In the Cloudflare dashboard, open **Workers & Pages**, choose your Pages project, and add your domain under **Custom domains**. You can also add one to the Worker.
2. Tell setup the new addresses:

```bash
npm run setup -- --app-url https://money.yourdomain.com --api-url https://api.money.yourdomain.com
```

Leave out `--api-url` if you only added a domain for the app.

Switching addresses moves the app, not your data. Before you switch, open the app on every device and let it sync (**Settings → Sync now**). Each browser keeps a separate copy of the app for each address, and the old address stops syncing after the switch. Then open the new address on each device, add it to your home screen again if you like, and sign in.

## Cost and limits

Cloudflare's free Workers plan covers personal and family use. As of December 2026 it includes 100,000 Worker requests a day, and for D1 5 million rows read a day, 100,000 rows written a day, and storage of 500 MB per database (5 GB per account). If a daily D1 limit is reached, sync pauses until midnight UTC. Your ledger keeps working on your devices in the meantime, because it lives in the browser. See [Cloudflare's pricing](https://developers.cloudflare.com/workers/platform/pricing/) for current numbers. Receipts use [R2](https://developers.cloudflare.com/r2/pricing/), which charges for storage and requests beyond its free allowance.

## Setup flags

| Flag                            | What it does                                                                                                                  |
| ------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `--email <address>`             | The email for your first sign-in link                                                                                         |
| `--yes`                         | Never ask a question; fail with the missing flag instead                                                                      |
| `--account-id <id>`             | Pick a Cloudflare account when your login has several                                                                         |
| `--worker-name <name>`          | Worker name (default `pancakemaker-api`)                                                                                      |
| `--database-name <name>`        | D1 database name (default `pancakemaker`)                                                                                     |
| `--pages-project <name>`        | Pages project name (default `pancakemaker`)                                                                                   |
| `--app-url <url>`               | Your own app address                                                                                                          |
| `--api-url <url>`               | Your own API address                                                                                                          |
| `--with-email`                  | Turn on email sign-in                                                                                                         |
| `--email-from <address>`        | Sender address for sign-in emails                                                                                             |
| `--with-receipts`               | Keep receipts, stored in R2                                                                                                   |
| `--with-scanning`               | Read receipts automatically with your Anthropic key                                                                           |
| `--receipts-bucket <name>`      | R2 bucket name (default `pancakemaker-receipts`). Changing it later doesn't move stored files, so older receipts stop opening |
| `--scans-per-month <number>`    | Scans per person each month (default 100)                                                                                     |
| `--receipt-storage-mb <number>` | Receipt storage per person in MB (default 1024)                                                                               |
| `--use-existing`                | Reuse same-named resources from an earlier setup                                                                              |

`--receipts-bucket`, `--scans-per-month` and `--receipt-storage-mb` do nothing unless receipts are on or you are turning them on.

## Troubleshooting

Start with `npm run doctor`.

| What you see                                         | What to do                                                                                                                                                                         |
| ---------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `You’re not logged in to Cloudflare`                 | Run `npx wrangler login`, then `npm run setup` again.                                                                                                                              |
| `This Cloudflare account already has a …`            | If it's from an earlier Pancakemaker setup, add `--use-existing`. Otherwise choose other names with `--pages-project`, `--database-name`, `--worker-name` and `--receipts-bucket`. |
| `R2 isn’t turned on for this Cloudflare account`     | Turn on R2 in the Cloudflare dashboard (the message has the link), then run setup again.                                                                                           |
| `Missing … Pass --…`                                 | Add the flag it names and run setup again.                                                                                                                                         |
| The Worker deploy mentions a `workers.dev` subdomain | Open the onboarding link setup prints (or **Workers & Pages** in the Cloudflare dashboard), choose a `workers.dev` subdomain, then run setup again.                                |
| Setup finished without a sign-in link                | Run `npm run sign-in-link -- you@example.com`.                                                                                                                                     |
| `… isn’t answering yet`                              | New addresses can take a few minutes. Run `npm run doctor` later.                                                                                                                  |
| Doctor: `API accepts the app` failed                 | The app address changed, for example to a custom domain. Run `npm run setup -- --app-url https://…`.                                                                               |
| Sign-in says the code expired                        | Codes from **Add a device** last 15 minutes, and links from `sign-in-link` last 60. Make a new one.                                                                                |
| `Too many attempts. Request a new code.`             | Make a new code from **Add a device** or `npm run sign-in-link`.                                                                                                                   |
| `Too many sign-in codes requested`                   | Use a code or link you already have, or wait 15 minutes for the old ones to expire.                                                                                                |
| The app says **Signed out**                          | Usually the device went unused for 90 days. Choose **Sign in again**, then use **Add a device** on another device or `npm run sign-in-link`.                                       |
| Sync errors mentioning D1's free tier daily limit    | Wait until midnight UTC, or move to Cloudflare's Workers Paid plan.                                                                                                                |

## Removing it

In the Cloudflare dashboard, delete the Worker and the Pages project under **Workers & Pages**, and the D1 database under **Storage & Databases → D1**. Then delete `.selfhost.json` from your copy of the repo. Your ledger stays in each browser until you clear it there.

If you turned on receipts, delete the R2 bucket too, under **Storage & Databases → R2**. Cloudflare only deletes an empty bucket, so first empty it from the bucket's **Settings** tab. This deletes the receipt files.

## For AI agents

Follow these steps in order. Use the setup tool; don't run wrangler commands yourself to create or deploy resources.

1. Check for git (`git --version`) and Node 22 or later (`node --version`). If either is missing, ask the user before installing it with their package manager.
2. If the repo isn't cloned yet, clone `https://github.com/momentmaker/pancakemaker.git`. If it is, run `git pull`. Then run `npm install` (always, so updates pick up new dependencies).
3. Run `npx wrangler whoami`. If it says you're not logged in, run `npx wrangler login`, which opens a browser for the user to approve. If your shell can't open a browser, ask the user to run `npx wrangler login` themselves and tell you when it's done.
4. If `.selfhost.json` doesn't exist, ask the user exactly three things: the email they'll sign in with, whether they want email sign-in (default no; it needs their own domain and a Resend account), and whether they want to keep receipts (default no; it needs R2 turned on in their Cloudflare dashboard, which may ask for a payment method). Don't ask about anything else. The defaults are fine. If they want email sign-in, also ask for the sender address, then ask them to run `npm run setup -- --with-email --email-from "<sender>" --email <their email>` in their own terminal, with `--with-receipts` added if they want receipts, because setup asks for the Resend key with a hidden prompt you can't answer. Setup also asks them about receipts there: tell them to answer `n` to keeping receipts if they didn't want them, and `n` to reading them automatically unless they have an Anthropic key ready. When they say it finished, continue at step 6.
5. Run `npm run setup -- --yes --email <their email>`, adding `--with-receipts` if they want receipts. To add receipts to an existing copy, run `npm run setup -- --yes --with-receipts`. Setup builds and deploys, so it can take several minutes: allow at least 10 minutes, or run it in the background, and don't interrupt it. If the deploy fails mentioning a `workers.dev` subdomain, give the user the onboarding link setup printed, wait until they've picked a subdomain, then run the same command again. If setup reports several Cloudflare accounts, show them to the user, ask which one, and run it again with `--account-id <id>`. If setup says resources with the same names already exist, ask the user whether they're from an earlier Pancakemaker setup. If yes, add `--use-existing`. If not, ask for other names. If setup says R2 isn't turned on, ask the user to turn it on in the Cloudflare dashboard, then run the same command again.
6. Run `npm run doctor`. Fix each failure using the fix it prints, then run doctor again until it passes. A brand-new app address can take a few minutes to start answering, so wait and retry before treating that as a failure.
7. If receipts are on, tell the user that reading them automatically is optional and uses their own Anthropic API key. Setup asks for the key with a hidden prompt, so they run `npm run setup -- --with-scanning` in their own terminal. Never ask them to give you the key.
8. Give the user their app address, the sign-in link from setup, how to install it on their phone (open the address, then Add to Home Screen), and how to add devices (Settings → Add a device).

Hard rules:

- Never edit `workers/api/wrangler.toml` or any source file to get setup working. If setup fails in a way doctor doesn't explain, stop and show the user the error.
- Never print, log or commit secrets, including the Resend key, the Anthropic key and the sign-in secret.
- Never run `npm login`. It signs in to the npm registry and has nothing to do with Pancakemaker.
- Never create paid resources or upgrade the user's Cloudflare plan without asking.
