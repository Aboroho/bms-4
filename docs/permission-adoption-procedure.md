# Permission baseline adoption procedure

The Phase-2 permission schema (two-scope catalogue, `UserStoreRole`,
store-scoped courier accounts and payments, dropped legacy assignment tables)
ships as a **single baseline migration**: `prisma/migrations/20261219120000_init`.

How that baseline reaches a database depends on which kind of database it is.

## Fresh databases (test, e2e, new deployments)

`prisma migrate deploy` (or the e2e orchestrator's raw-SQL runner, which
applies `prisma/migrations/*/migration.sql` in order and records
`_prisma_migrations`) creates the schema directly. Then run the seed:

- development: `npm run db:seed:dev` (creates the demo administrator with
  `mustChangePassword = false`)
- production: `npm run db:seed:production` (see `scripts/seed-production.ts` —
  it seeds the SYSTEM role templates and the production administrator)

## Existing databases created before the baseline (bms_dev, production)

These databases predate `20261219120000_init`, so the baseline migration does
not describe their history. Two supported paths:

1. **Deploy tooling**: register the baseline as already applied
   (`_prisma_migrations` row) and apply
   `docs/sql/permission-baseline-adoption.sql`, which brings an old-shape
   database to the Phase-2 end state: enum additions, the `UserStoreRole`
   table with backfills from the legacy assignment tables, store scoping for
   courier accounts/payments, then drops the legacy tables and columns. The
   script is idempotent (IF EXISTS guards everywhere) and preserves data
   through backfills before any `SET NOT NULL`.
2. **Direct SQL**: when `prisma migrate deploy` cannot run in the target
   environment (e.g. the sandbox's WASM schema-engine limitation), apply the
   baseline `migration.sql` **or** the adoption script with any SQL client,
   then insert the `_prisma_migrations` row manually so tooling knows the
   schema version:

   ```sql
   INSERT INTO _prisma_migrations (id, checksum, migration_name, finished_at, applied_steps_count)
   VALUES (gen_random_uuid()::text, '<sha256 of migration.sql>', '20261219120000_init', now(), 1);
   ```

   Finish with `node scripts/ensure-inventory-line-constraint.mjs` (verifies
   the typed inventory-line reference constraint that carries over from the
   pre-baseline database).

Either path ends with the same end state; the migration-reading unit tests
(`tests/unit/*migration.test.ts`) pin that contract.

## Production password rotation

`scripts/seed-production.ts` creates the initial administrator and employee
accounts with `mustChangePassword = true`, so every seeded credential must be
rotated at first sign-in (the app forces `/profile?forcePassword=1`). Never
deploy production with the development seed: `prisma/seed.ts` deliberately
leaves `mustChangePassword = false` for demo convenience only.

## Post-adoption checklist

1. `Permission` table holds exactly 145 rows (47 GLOBAL / 98 STORE) — the seed
   prunes unknown keys and inserts missing catalogue keys.
2. Role templates exist as SYSTEM roles (the legacy Administrator role keeps
   `riskLevel = SYSTEM`).
3. Every user has a `globalRoleId` and zero or more `UserStoreRole` rows.
4. Courier accounts and courier payments carry `storeId`.
5. `npm run build` is green and the suites pass (unit / UI / integration /
   browser e2e).
