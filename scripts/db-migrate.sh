#!/usr/bin/env bash
# Applies the checked-in PostgreSQL migration history, then verifies the
# database-only inventory policy constraint.
set -euo pipefail
cd "$(dirname "$0")/.."
# Prisma 7 downloads a native schema-engine binary; use the offline
# WASM-backed replacement unless the caller set their own override.
export PRISMA_SCHEMA_ENGINE_BINARY="${PRISMA_SCHEMA_ENGINE_BINARY:-$PWD/scripts/schema-engine.mjs}"
node scripts/ensure-database.mjs
node scripts/with-env.mjs npx prisma migrate deploy
node scripts/ensure-inventory-line-constraint.mjs
