#!/usr/bin/env bash
# DESTRUCTIVE: drops the configured database, recreates it, applies the schema
# and runs the development seed.
set -euo pipefail
cd "$(dirname "$0")/.."
node scripts/db-reset.mjs
bash scripts/db-generate.sh
bash scripts/with-engines.sh npx prisma db push --skip-generate --accept-data-loss
node scripts/migrations/add-movement-line-check.mjs
node scripts/migrations/reconcile-courier-payments.mjs
npx tsx prisma/seed.ts
