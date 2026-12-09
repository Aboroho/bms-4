# Shoes & Bags Business Management System

A feature-first modular monolith for multi-store shoes and bags retail operations. The production data store is MySQL/MariaDB; Prisma models cover identity/access, catalog/manual costing, inventory ledger, purchasing, customers, orders, courier events, payments, returns, transfers and activity history.

## Requirements

- Node.js 20.9+ (Node 22 recommended)
- MySQL 8 or MariaDB with InnoDB enabled
- npm

## Local setup

1. Install dependencies: `npm install`
2. Copy `.env.example` to `.env` and set `DATABASE_URL`, a unique `BETTER_AUTH_SECRET`, and `BETTER_AUTH_URL`.
3. Create an empty MySQL database and apply the schema: `npm run db:migrate -- --name init`
4. Set `ADMIN_NAME`, `ADMIN_EMAIL`, and a strong `ADMIN_PASSWORD` in `.env`; provision the initial Administrator and development sample dataset with `npm run db:seed`.
5. Start the application: `npm run dev`

The initial administrator is created only by the seed command. In non-production environments, `npm run db:seed` also creates an idempotent demo store, catalog with variants, supplier and received purchase, stock ledger, sample customers and orders, and employee profiles without login accounts. These records are clearly labeled as demo data. They are skipped in production unless `BMS_SEED_DEMO_DATA=true` is set; setting it to `false` skips them in any environment. The demo set is inserted once and later seed runs leave it untouched. Public sign-up is disabled by default. Never use the example values as production credentials. Use TLS for production database and app connections, rotate secrets, and deploy schema changes with `npm run db:deploy` before seeding.

The generated initial migration is for a fresh, empty database. Do not apply it to an existing business database without a reviewed incremental migration and data backfill; in particular, `PurchaseReceipt.requestHash` is non-null and existing receipt rows need a valid fingerprint before that constraint is introduced.

## Useful commands

- `npm run typecheck` — strict TypeScript check
- `npm run lint` — ESLint
- `npm test` — unit tests
- `npm run db:generate` — regenerate Prisma Client
- `npm run db:studio` — local database browser

## Configuration notes

- Currency is BDT and the business timezone is `Asia/Dhaka`.
- All money fields use MySQL `DECIMAL`; application calculations use decimal arithmetic.
- Current product/variant cost is manually maintained and has immutable history. Receipt cost remains on receipt batches and never changes catalogue cost.
- Without a configured database, the UI shows a setup state and does not invent sample operational results. The seed command creates the demo dataset only in a configured development database (or when explicitly opted into in production).
- Courier credentials are server-side only. Steadfast submissions stay unavailable until valid credentials and a provider URL are configured; they are never simulated.

## Architecture

- `src/app` — route composition and layouts
- `src/features` — business modules, Zod schemas, query/service/action boundaries
- `src/integrations/courier` — provider-neutral courier contract and Steadfast adapter
- `src/lib` — Prisma, auth, permissions, money/date/error utilities
- `prisma` — MySQL schema, migrations and seed
- `tests/unit` — domain rule tests

See `IMPLEMENTATION_PLAN.md` for milestones and assumptions.
