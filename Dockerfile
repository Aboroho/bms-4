# syntax=docker/dockerfile:1
# The syntax directive enables the BuildKit cache mounts used below.

# ---------------------------------------------------------------------------
# deps — install once, generate the Prisma Client exactly once.
#
# Mirrors CI (.github/workflows/ci.yml): `npm ci --ignore-scripts` followed
# by a single explicit `prisma generate`. The package.json `postinstall`
# generate is a host-dev convenience; --ignore-scripts keeps it from running
# (twice) here. Generation needs no live database (prisma.config.ts tolerates
# a missing DATABASE_URL); the URL below is a placeholder for tooling that
# inspects it. The builder stage reuses the same placeholder and never dials
# it either: no page queries the database during `next build` because every
# database-backed segment (auth, dashboard, Ecommerce site admin) declares
# `force-dynamic` and renders per request. The npm cache mount persists
# downloads across image builds.
# ---------------------------------------------------------------------------
FROM node:22-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY prisma ./prisma
COPY prisma.config.ts ./prisma.config.ts
COPY scripts/env.mjs ./scripts/
ENV DATABASE_URL=postgresql://build:build@127.0.0.1:5432/bms_build?schema=public
RUN --mount=type=cache,target=/root/.npm,id=bms-npm-cache,sharing=locked \
    npm ci --ignore-scripts --no-audit --no-fund \
    && npm run db:generate

# ---------------------------------------------------------------------------
# builder — compile the Next.js standalone output.
#
# Values below are build-only placeholders; runtime configuration is supplied
# by Compose or the deployment environment and is never baked into the image.
# Reuses the Prisma Client generated in `deps`. The .next/cache mount keeps
# Next's compilation cache across builds, so a source-only change no longer
# forces a cold rebuild; the cache is build scratch only — never shipped.
# ---------------------------------------------------------------------------
FROM deps AS builder
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    DATABASE_URL=postgresql://build:build@127.0.0.1:5432/bms_build?schema=public \
    BETTER_AUTH_SECRET=build-only-secret-not-for-runtime-0000000000000000 \
    COURIER_CREDENTIALS_ENCRYPTION_KEY=0000000000000000000000000000000000000000000000000000000000000000 \
    ECOMMERCE_CREDENTIALS_ENCRYPTION_KEY=0000000000000000000000000000000000000000000000000000000000000000 \
    INTEGRATION_CREDENTIALS_ENCRYPTION_KEY=0000000000000000000000000000000000000000000000000000000000000000
# Optional build-time parallelism cap (validated in next.config.ts). Unset
# lets Next.js choose its worker count. Build-only — never a runtime setting.
ARG NEXT_BUILD_CPUS=
ENV NEXT_BUILD_CPUS=${NEXT_BUILD_CPUS}
COPY . .
RUN --mount=type=cache,target=/app/.next/cache,id=bms-next-cache,sharing=locked \
    mkdir -p public \
    && npm run build

# ---------------------------------------------------------------------------
# runner — the lean serving image, from Next's standalone output only.
#
# No full node_modules, no source tree, no recursive chown: the only
# writable path is /app/storage (the persistent volume mount point), created
# here with the runtime user's ownership so a fresh named volume inherits
# it. Runs as the non-root `nextjs` user (1001).
# ---------------------------------------------------------------------------
FROM node:22-bookworm-slim AS runner
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    HOSTNAME=0.0.0.0 \
    PORT=3000
WORKDIR /app
RUN groupadd --system --gid 1001 nodejs \
    && useradd --system --uid 1001 --gid nodejs nextjs \
    && mkdir -p /app/storage \
    && chown nextjs:nodejs /app/storage
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static
COPY --from=builder --chown=nextjs:nodejs /app/public ./public
USER nextjs
EXPOSE 3000
CMD ["node", "server.js"]

# ---------------------------------------------------------------------------
# maintenance — one-shot production migrations + first-admin seed.
#
# Deliberately independent of `deps`/`builder`/`runner`: building this target
# runs NO Next.js production build and ships no application server — only
# what the documented commands need:
#   docker compose --profile maintenance run --rm maintenance npm run db:migrate
#   docker compose --profile maintenance run --rm maintenance npm run db:seed:prod
# `prisma` and `tsx` are production dependencies, so a production-only
# install is sufficient; the Prisma Client is generated here from the same
# schema/migrations. BuildKit builds only the stages a target depends on,
# so `--target maintenance` never touches the Next.js build. Bootstrap
# secrets (SEED_*) exist only in this service's Compose environment, never
# in the image. The default command is a read-only migration-status check;
# the container exits when it finishes.
# ---------------------------------------------------------------------------
FROM node:22-bookworm-slim AS maintenance
ENV NODE_ENV=production
WORKDIR /app
RUN groupadd --system --gid 1001 nodejs \
    && useradd --system --uid 1001 --gid nodejs nextjs
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm,id=bms-npm-cache,sharing=locked \
    npm ci --omit=dev --ignore-scripts --no-audit --no-fund
COPY prisma ./prisma
COPY prisma.config.ts ./prisma.config.ts
# scripts/: env loader (prisma.config.ts imports it), the production seed
# entry point and its permission-seeding helper.
COPY scripts ./scripts
# scripts/seed-permissions.ts imports the permission catalogue from src/;
# that subtree (pure data modules) is the seed's only src dependency.
COPY src/lib/permissions ./src/lib/permissions
# Generate the Prisma Client (placeholder URL is build-only; prisma.config.ts
# tolerates it and generation never connects). One ownership pass so the
# runtime user owns the tree, as in the previous maintenance image.
RUN DATABASE_URL=postgresql://build:build@127.0.0.1:5432/bms_build?schema=public \
        npm run db:generate \
    && chown -R nextjs:nodejs /app
USER nextjs
CMD ["npx", "prisma", "migrate", "status"]
