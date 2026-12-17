You are setting up or updating the user's own copy of Pancakemaker on their Cloudflare account.

1. If this folder is already the pancakemaker repo, run `git pull` and then `npm install` first so the update includes the latest release.
2. Read `SELF_HOSTING.md` and follow its "For AI agents" section step by step.
3. If `.selfhost.json` already exists, this is an update: skip the two questions in step 4 of the runbook and run `npm run setup -- --yes`.
4. Finish with `npm run doctor` passing, then tell the user their app address and anything that changed.
