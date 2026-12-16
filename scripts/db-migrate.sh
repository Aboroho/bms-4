#!/usr/bin/env bash
# Applies additive Prisma schema changes. Destructive changes require an
# explicit, narrowly scoped migration before db push; this script never accepts
# blanket data loss.
set -euo pipefail
cd "$(dirname "$0")/.."
bash scripts/db-generate.sh
node scripts/migrations/drop-derived-line-resolution.mjs
node scripts/migrations/add-order-line-audit-fields.mjs
node scripts/migrations/add-return-delivery-allocation-fields.mjs
node scripts/migrations/remove-legacy-order-dispatch-permission.mjs
node scripts/migrations/replace-on-hand-with-available.mjs
bash scripts/with-engines.sh npx prisma db push --skip-generate
node scripts/migrations/add-movement-line-check.mjs
node scripts/migrations/backfill-purchase-receipt-lifecycle.mjs
node scripts/migrations/reconcile-courier-payments.mjs
node scripts/migrations/add-inventory-rack-permissions.mjs
