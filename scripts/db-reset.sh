#!/usr/bin/env bash
# Destructive: clears every row from the explicitly confirmed database, keeps
# the database itself, synchronizes the current schema, and loads the seed.
set -euo pipefail
cd "$(dirname "$0")/.."
node scripts/clear-database-data.mjs
bash scripts/db-generate.sh
node scripts/with-env.mjs bash scripts/with-engines.sh npx prisma db push --skip-generate --accept-data-loss
node scripts/ensure-inventory-line-constraint.mjs
node --conditions=react-server --import tsx prisma/seed.ts
