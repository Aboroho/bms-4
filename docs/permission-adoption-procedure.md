# Permission bootstrap (first production)

The permission model ships entirely inside the repository's **single baseline
migration**, `prisma/migrations/20261001000000_first_production_baseline`:
the two-scope catalogue tables, `UserStoreRole`, store-scoped courier
accounts and payments, and every other current table/enum/index/constraint.
There are no legacy assignment tables (`UserStore`, `UserOrderStore`,
`UserStockViewStore` do not exist), and there is **no production database
yet** — the baseline initialises a completely empty PostgreSQL. Nothing
needs to be "adopted" onto an existing database; if a database matters, it
was created by this baseline and evolves by forward-only migrations from
here on (see [data-preserving upgrades](operations/data-preserving-upgrades.md)).

## Initialising a fresh database

```bash
# 1. Point DATABASE_URL at a new, empty PostgreSQL database, then apply
#    the baseline (the only checked-in migration):
npx prisma migrate deploy

# 2. Verify the schema and every database-only object landed:
node scripts/verify-db-baseline.mjs
npx prisma migrate status        # "Database schema is up to date!"

# 3. Seed roles, permissions and the first administrator:
npm run db:seed:prod             # production (requires NODE_ENV=production)
#    — or, for local/disposable databases only:
npm run db:seed:dev
```

CI runs exactly this sequence on every push/pull request (the `db-baseline`
job in `.github/workflows/ci.yml`), including the production seed against
the fresh database, so a broken baseline fails before it can ship.

The seed synchronises the `Permission` table with the deployed catalogue
(`PERMISSIONS` in `src/lib/permissions/catalogue.ts` — unknown keys are
pruned, missing keys inserted) and creates the SYSTEM `Role` templates.
After the seed, every user carries a global role (`globalRoleId`) and zero
or more `UserStoreRole` rows granting STORE-scope permissions per store.
Effective permissions (direct selections plus catalogue-prerequisite
closure) are computed in code at session load and authorization time —
derived grants are never persisted (see `permission-matrix.md`).

Store scopes are derived, not assigned: order creation scope = stores
holding `orders.create`; stock-visibility scope = stores holding
`inventory.stock.view` (a same-store prerequisite of `orders.create`, so
order stores are always a subset of stock-view stores). See
`stock-visibility.md`. Authorization for every store-scoped operation is
checked against the operation's actual target/owning store
(`canInStore`), never against the caller's active-store selection.

## Prisma CLI notes (Prisma 7.x, driver-adapter environment)

This repository runs Prisma 7.10.1 with the standard CLI. Migrate and
introspection commands execute the native `schema-engine` binary, which the
CLI resolves/downloads from binaries.prisma.sh on first use in an
environment (network access to that host is required once; afterwards it is
cached). Prisma also supports overriding that binary with the
`PRISMA_SCHEMA_ENGINE_BINARY` environment variable for operators who
maintain their own engine binary.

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

## Post-bootstrap checklist

1. `Permission` table matches the deployed catalogue exactly — the seed
   prunes unknown keys and inserts missing catalogue keys (compare against
   `PERMISSIONS` in `src/lib/permissions/catalogue.ts`).
2. Role templates exist as SYSTEM roles (the legacy Administrator role keeps
   `riskLevel = SYSTEM`).
3. Every user has a `globalRoleId` and zero or more `UserStoreRole` rows.
4. Courier accounts and courier payments carry `storeId`.
5. `node scripts/verify-db-baseline.mjs` passes and `prisma migrate status`
   is clean; `npm run build` is green and the suites pass
   (unit / UI / integration / browser e2e).
