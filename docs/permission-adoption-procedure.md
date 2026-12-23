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
2. **Direct SQL**: when the Prisma CLI cannot run in the target environment at
   all (no Node runtime, air-gapped install), apply the baseline
   `migration.sql` **or** the adoption script with any SQL client, then insert
   the `_prisma_migrations` row manually so tooling knows the schema version:

   ```sql
   INSERT INTO _prisma_migrations (id, checksum, migration_name, finished_at, applied_steps_count)
   VALUES (gen_random_uuid()::text, '<sha256 of migration.sql>', '20261219120000_init', now(), 1);
   ```

   Finish with `node scripts/ensure-inventory-line-constraint.mjs` (verifies
   the typed inventory-line reference constraint that carries over from the
   pre-baseline database).

Either path ends with the same end state; the migration-reading unit tests
(`tests/unit/*migration.test.ts`) pin that contract.

## Prisma CLI notes (driver-adapter environment)

`prisma.config.ts` runs the JS schema engine through `@prisma/adapter-pg`.
`scripts/prisma-pg-catalog.ts` wraps the pool so catalog-typed columns (`name`
and friends, which the adapter's type mapper does not know) are read as Text —
without it every `prisma migrate` command fails in
`sql_migration_persistence::initialize` with "Column type 'name' could not be
deserialized from the database". With the shim in place:

- `npm run db:migrate` / `prisma migrate deploy` / `prisma migrate status` work
  against any database.
- `prisma migrate diff --from-empty --to-schema-datamodel` and
  `--from-schema-datamodel --to-schema-datamodel` work (the migration-building
  flow).
- `prisma migrate dev` and `prisma db pull` (live-database introspection) and
  `migrate diff --from-url …` remain unavailable: the schema engine's
  introspection either traps in WASM or is refused by the CLI when a driver
  adapter is configured. Build development migrations with the datamodel diff
  forms plus `npm run db:migrate` instead.

Keep `url = env("DATABASE_URL")` in the schema's datasource block even though
the adapter supplies the connection and the CLI warns about it: removing it
makes the CLI try to download classic engines from binaries.prisma.sh, which
offline environments cannot reach.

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
