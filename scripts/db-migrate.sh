#!/usr/bin/env bash
# Applies the checked-in PostgreSQL migration history, then verifies policy
# invariants Prisma's schema language cannot express and repairs legacy data.
set -euo pipefail
cd "$(dirname "$0")/.."
node scripts/with-env.mjs npx prisma migrate deploy
node scripts/ensure-inventory-line-constraint.mjs
node scripts/maintenance/reconcile-courier-payments.mjs
