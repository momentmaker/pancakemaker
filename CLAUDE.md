# Pancakemaker

## Working tree

Work directly in the main tree. Don't use git worktrees.

## Before pushing

Run `npx prettier --check .` from the repo root and fix any issues.

## SQLite Migrations

This project uses wa-sqlite in the browser with IndexedDB persistence. Migrations are versioned and immutable once applied.

**NEVER** modify an existing migration that may have been applied in a user's browser. The migration system records version numbers in `schema_migrations` and skips already-applied versions. Changing the SQL of an applied migration has no effect — the old SQL is what ran.

**ALWAYS**:

- Add a new migration with the next version number for schema changes
- Use `IF NOT EXISTS` / `IF EXISTS` to make migrations idempotent where possible
- Consider that users may have run ANY previous version of the code — their DB state may not match what the current migration history implies
- Test that `createExpense`, `createPanel`, and other INSERT queries work against the migrated schema (FK constraints with `PRAGMA foreign_keys=ON` validate referenced tables at statement preparation time, not just execution)
- Verify migrations in the browser, not just in tests (tests always run all migrations fresh; the browser may have a mix of old and new)
