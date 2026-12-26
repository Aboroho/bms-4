# Data-preserving upgrade strategy

How this codebase is upgraded **without** risking existing business data. This
document is the operational contract for anyone running migrations, seeds, or
`prisma` commands against a real database.

## Rules for existing (business) databases

1. **Forward-only migrations.** Schema changes travel exclusively as checked-in
   SQL in `prisma/migrations/<timestamp>_<name>/migration.sql`, applied with
   `prisma migrate deploy`. Never use `prisma migrate dev`, `migrate reset`, or
   `db push` against a shared or production database — they can rewrite or drop
   data to match a local schema state.
2. **No ad-hoc DDL.** Statements that alter tables, constraints, or indexes are
   written as migrations and reviewed like code. The application never issues
   DDL at runtime.
3. **Additive-first.** New columns are nullable or have safe defaults; backfills
   run as separate, idempotent migrations (`UPDATE` only, batched for large
   tables). Destructive steps (dropping a column, narrowing a type) come in a
   later release after no code reads the old shape anymore.
4. **Back up before deploying.** A logical dump (`pg_dump`) taken immediately
   before `migrate deploy` is the rollback plan: forward-only migrations do not
   auto-revert, so restore-from-backup is the recovery path.
5. **Seeds never touch existing rows destructively.** `npm run db:seed:dev`
   upserts development fixtures and is only for local/disposable databases.
   Production data is loaded once via `scripts/seed-production.ts` with explicit
   operator intent; it must not be re-run as part of a code deploy.
6. **Integration and E2E tests use disposable databases only.** The test
   configuration (`.env.test`) must always point at a URL containing `test`.
   Browser E2E provisions its own embedded PostgreSQL under `/tmp` and deletes
   it after the run (see `scripts/e2e-browser.mjs`).

## Standard upgrade procedure

```bash
# 1. Back up the target database (operator-run, outside the app):
pg_dump "$DATABASE_URL" > backup-$(date +%Y%m%d%H%M).dump

# 2. Deploy the new application code, then apply pending migrations:
npx prisma migrate deploy

# 3. Verify:
npx prisma migrate status
```

- `migrate deploy` applies **only** pending migrations; it never resets.
- Each migration runs in a transaction where the database allows it, so a
  failed step leaves the previous state intact.
- If a migration fails, fix it forward (a new migration); do not edit an
  already-applied migration file.

## Migration history consolidation (2026-12-26)

The checked-in migration history is now a **single baseline migration**,
`prisma/migrations/20261226120000_init/migration.sql`, generated from the
current `prisma/schema.prisma`. It contains every table, enum, index, foreign
key and constraint, plus the database-only SQL block appended at the end of
the file (the inventory typed-line `CHECK`, the Ready Parcel partial unique
index, and the order-cache invalidation functions/triggers) preserved from
the previous history.

Consequences operators must respect:

- **Fresh databases** (development, test, new deployments) are provisioned by
  `prisma migrate deploy` applying the baseline, followed by the appropriate
  seed. This is the only supported use of the baseline.
- **Existing databases created from earlier migration histories are not
  compatible.** Their `_prisma_migrations` records describe a different
  history, and `migrate deploy` would try to apply the baseline on top of a
  populated schema. Do **not** run `db:migrate` against such a database, and
  do not reset it to make the baseline fit unless every row is expendable.
- Bringing an existing business database to the current schema requires a
  separately reviewed, data-preserving migration plan for that database —
  backup first, transform in place, verify row counts and invariants, then
  register the baseline as applied. The reviewed permission-schema adoption
  path in `docs/permission-adoption-procedure.md` (with
  `docs/sql/permission-baseline-adoption.sql`) covers databases that predate
  the Phase-2 permission schema; anything newer needs its own reviewed diff.
- New schema changes after this consolidation follow the normal forward-only
  flow: `db:migrate:dev` locally, review, commit, then `migrate deploy`.
