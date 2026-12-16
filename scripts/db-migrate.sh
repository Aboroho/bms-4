#!/usr/bin/env bash
# Synchronizes the database to the current Prisma schema. Historical migrations
# were consolidated into the checked-in current-policy baseline; the supported
# setup path is schema push plus the two policy invariants Prisma cannot express.
set -euo pipefail
cd "$(dirname "$0")/.."
bash scripts/db-generate.sh
node scripts/with-env.mjs bash scripts/with-engines.sh npx prisma db push --skip-generate
node scripts/ensure-inventory-line-constraint.mjs
node scripts/maintenance/reconcile-courier-payments.mjs
