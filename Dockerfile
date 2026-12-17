# Install dependencies and generate Prisma Client with the schema available.
FROM node:22-bookworm-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY prisma ./prisma
COPY prisma.config.ts ./prisma.config.ts
COPY scripts/env.mjs scripts/prisma-pg-name-compat.mjs ./scripts/
ENV DATABASE_URL=postgresql://build:build@127.0.0.1:5432/bms_build?schema=public
RUN npm ci

# Build the Next.js application. These values are build-only placeholders;
# runtime configuration is supplied by Compose or the deployment environment.
FROM deps AS builder
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    DATABASE_URL=postgresql://build:build@127.0.0.1:5432/bms_build?schema=public \
    BETTER_AUTH_SECRET=build-only-secret-not-for-runtime-0000000000000000 \
    COURIER_CREDENTIALS_ENCRYPTION_KEY=0000000000000000000000000000000000000000000000000000000000000000 \
    ECOMMERCE_CREDENTIALS_ENCRYPTION_KEY=0000000000000000000000000000000000000000000000000000000000000000
COPY . .
RUN mkdir -p public storage/uploads \
    && npm run db:generate \
    && npm run build

# Keep Prisma CLI, migration scripts, seed source, and runtime dependencies in
# the image so migrations/seeding can be invoked with `docker compose run`.
FROM node:22-bookworm-slim AS runner
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    HOSTNAME=0.0.0.0 \
    PORT=3000
WORKDIR /app
RUN groupadd --system --gid 1001 nodejs \
    && useradd --system --uid 1001 --gid nodejs nextjs \
    && mkdir -p /app/storage/uploads
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/.next ./.next
COPY --from=builder /app/public ./public
COPY --from=builder /app/src ./src
COPY --from=builder /app/prisma ./prisma
COPY --from=builder /app/scripts ./scripts
COPY --from=builder /app/package.json ./package.json
COPY --from=builder /app/prisma.config.ts ./prisma.config.ts
COPY --from=builder /app/next.config.ts ./next.config.ts
COPY --from=builder /app/tsconfig.json ./tsconfig.json
RUN chown -R nextjs:nodejs /app
USER nextjs
EXPOSE 3000
CMD ["npm", "run", "start"]
