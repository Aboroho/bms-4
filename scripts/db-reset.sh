#!/usr/bin/env bash
# Destructive: clears every application row in the explicitly confirmed
# PostgreSQL database, preserves the schema and migration history, synchronizes
# the current Prisma schema, and loads the seed.
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ "${NODE_ENV:-development}" == "production" ]]; then
  echo "Refusing to reset the database in production." >&2
  exit 1
fi
node scripts/clear-database-data.mjs
node scripts/with-env.mjs npx prisma db push --skip-generate --accept-data-loss
node scripts/ensure-inventory-line-constraint.mjs
npm run db:seed:dev
