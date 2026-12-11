#!/usr/bin/env bash
# Runs a command with Prisma engine env vars pointed at locally cached engine
# artifacts, so Prisma works in sandboxes without access to binaries.prisma.sh.
# On a normal developer machine or CI with internet access this is unnecessary
# but harmless.
set -euo pipefail
cd "$(dirname "$0")/.."
eval "$(node scripts/setup-engines.mjs --exports)"
exec "$@"
