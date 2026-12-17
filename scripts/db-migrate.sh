#!/usr/bin/env bash
# Applies the checked-in PostgreSQL migration history, then verifies the
# database-only inventory policy constraint.
set -euo pipefail
cd "$(dirname "$0")/.."
node scripts/ensure-database.mjs
node scripts/with-env.mjs npx prisma migrate deploy
node scripts/ensure-inventory-line-constraint.mjs
