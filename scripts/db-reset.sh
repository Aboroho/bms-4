#!/usr/bin/env bash
# Destructive: clears every application row in the explicitly confirmed
# PostgreSQL database, preserves the schema and migration history, synchronizes
# the current Prisma schema, and loads the seed.
set -euo pipefail
cd "$(dirname "$0")/.."
node scripts/clear-database-data.mjs
node scripts/with-env.mjs npx prisma db push --skip-generate --accept-data-loss
node scripts/ensure-inventory-line-constraint.mjs
node --conditions=react-server --import tsx prisma/seed.ts
