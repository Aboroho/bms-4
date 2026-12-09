#!/usr/bin/env bash
# Best-effort Prisma client generation. Falls back to locally cached engine
# artifacts when the Prisma engine CDN is unreachable (restricted networks).
set -uo pipefail
cd "$(dirname "$0")/.."
if ! npx prisma generate >/dev/null 2>&1; then
  eval "$(node scripts/setup-engines.mjs --exports)"
  npx prisma generate
fi
