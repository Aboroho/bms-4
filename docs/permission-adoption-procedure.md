# Permission baseline adoption procedure

The Phase-2 permission schema (two-scope catalogue, `UserStoreRole`,
store-scoped courier accounts and payments, dropped legacy assignment tables)
ships inside the repository's **single baseline migration**:
`prisma/migrations/20261226120000_init` (consolidated 2026-12-26; earlier
baseline names are obsolete).

How that baseline reaches a database depends on which kind of database it is.

## Fresh databases (test, e2e, new deployments)

`prisma migrate deploy` (or the e2e orchestrator's raw-SQL runner, which
applies `prisma/migrations/*/migration.sql` in order and records
`_prisma_migrations`) creates the schema directly. Then run the seed:

- development: `npm run db:seed:dev` (creates the demo administrator with
  `mustChangePassword = false`)
- production: `npm run db:seed:prod` (see `scripts/seed-production.ts` —
  it seeds the SYSTEM role templates and the production administrator)

## Existing databases created before the baseline (bms_dev, production)

These databases predate the consolidated baseline, so the baseline migration
does not describe their history. Two supported paths:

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
   VALUES (gen_random_uuid()::text, '<sha256 of migration.sql>', '20261226120000_init', now(), 1);
   ```

   Then verify the database-only objects from the baseline tail survived or
   exist: the `InventoryMovement_exact_typed_line_ref` CHECK, the Ready Parcel
   partial unique index, and the `bms_order_cache_*` triggers. Pre-baseline
   databases may already carry equivalents; if the typed-line CHECK is
   missing, validate existing `InventoryMovement` rows against the typed-line
   policy first, then add the reviewed CHECK from the baseline migration.

Either path ends with the same permission end state. Note the adoption script
targets the Phase-2 permission schema; databases older than that may still
differ from the current schema in later areas (conversations, bulk
operations, and so on). Before registering the baseline, diff the database
against `prisma/schema.prisma`
(`prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma`)
and plan any remaining reviewed steps. The migration-reading unit tests
(`tests/unit/*migration.test.ts`) pin the baseline content contract.

## Prisma CLI notes (Prisma 7.x, driver-adapter environment)

This repository runs Prisma 7.10.1 with the standard CLI. Migrate and
introspection commands execute the native `schema-engine` binary, which the
CLI resolves/downloads from binaries.prisma.sh on first use in an environment
(network access to that host is required once; afterwards it is cached).
Prisma also supports overriding that binary with the
`PRISMA_SCHEMA_ENGINE_BINARY` environment variable for operators who maintain
their own engine binary — no repository script sets it.

Prisma 7.x configuration differences from 6.x:

- `url = env("DATABASE_URL")` must **not** appear in `prisma/schema.prisma` —
  the CLI rejects it. The connection lives in `datasource.url` in
  `prisma.config.ts`. (`prisma.config.ts` no longer configures an `adapter` or
  `engine: 'js'`; those 6.x keys are gone.)
- `prisma migrate diff` flags were renamed: `--from-schema-datamodel` /
  `--to-schema-datamodel` are now `--from-schema` / `--to-schema`, and
  `--from-url` / `--to-url` were removed in favour of
  `--from-config-datasource` / `--to-config-datasource` (which use the
  configured `datasource.url`).

The full CLI surface works against PostgreSQL: `npm run db:migrate` /
`migrate deploy` / `migrate status`, `migrate dev` (including fresh databases
and shadow-database flows), `db pull` (live-database introspection), and
`migrate diff` for the datamodel diff forms. Application-side, the catalog-type
shim in `src/lib/prisma-pg-catalog.ts` (used by `src/lib/db.ts`) maps catalog
types such as `name` to Text for the driver adapter; it is runtime code, not
migration tooling.

## Production password rotation

`scripts/seed-production.ts` creates the initial administrator and employee
accounts with `mustChangePassword = true`, so every seeded credential must be
rotated at first sign-in (the app forces `/profile?forcePassword=1`). Never
deploy production with the development seed: `prisma/seed.ts` deliberately
leaves `mustChangePassword = false` for demo convenience only.

## Post-adoption checklist

1. `Permission` table matches the deployed catalogue exactly — the seed
   prunes unknown keys and inserts missing catalogue keys (compare against
   `PERMISSIONS` in `src/lib/permissions/catalogue.ts`).
2. Role templates exist as SYSTEM roles (the legacy Administrator role keeps
   `riskLevel = SYSTEM`).
3. Every user has a `globalRoleId` and zero or more `UserStoreRole` rows.
4. Courier accounts and courier payments carry `storeId`.
5. `npm run build` is green and the suites pass (unit / UI / integration /
   browser e2e).
