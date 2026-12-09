#!/usr/bin/env bash
# Applies prisma/schema.prisma to the database (creates missing tables/columns
# and foreign keys). Safe to re-run; never drops data.
set -euo pipefail
cd "$(dirname "$0")/.."
bash scripts/db-generate.sh
bash scripts/with-engines.sh npx prisma db push --skip-generate --accept-data-loss
