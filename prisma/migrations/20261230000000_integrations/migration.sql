-- Integrations: platform provider credentials, connected external accounts
-- (BUSINESS / STORE scoped), and one-time OAuth state rows.
-- Forward-only. The production baseline migration is untouched.

-- CreateEnum
CREATE TYPE "IntegrationScopeType" AS ENUM ('BUSINESS', 'STORE');

-- CreateEnum
CREATE TYPE "IntegrationConnectionStatus" AS ENUM ('ACTIVE', 'ERROR', 'REVOKED', 'DISCONNECTED');

-- CreateTable
CREATE TABLE "IntegrationProviderCredential" (
    "id" TEXT NOT NULL,
    "provider" VARCHAR(60) NOT NULL,
    "encryptedCredentials" TEXT NOT NULL,
    "isConfigured" BOOLEAN NOT NULL DEFAULT false,
    "updatedById" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "IntegrationProviderCredential_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IntegrationConnection" (
    "id" TEXT NOT NULL,
    "provider" VARCHAR(60) NOT NULL,
    "externalAccountId" VARCHAR(191) NOT NULL,
    "displayName" VARCHAR(200) NOT NULL,
    "scopeType" "IntegrationScopeType" NOT NULL,
    "storeId" TEXT,
    "encryptedCredentials" TEXT NOT NULL DEFAULT '',
    "grantedScopes" VARCHAR(1000) NOT NULL DEFAULT '',
    "connectionStatus" "IntegrationConnectionStatus" NOT NULL DEFAULT 'ACTIVE',
    "expiresAt" TIMESTAMPTZ(3),
    "lastVerifiedAt" TIMESTAMPTZ(3),
    "lastError" VARCHAR(500),
    "createdById" TEXT,
    "disconnectedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "IntegrationConnection_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "IntegrationConnection_scope_store_check" CHECK (
        ("scopeType" = 'BUSINESS' AND "storeId" IS NULL)
        OR ("scopeType" = 'STORE' AND "storeId" IS NOT NULL)
    )
);

-- CreateTable
CREATE TABLE "IntegrationOAuthState" (
    "id" TEXT NOT NULL,
    "provider" VARCHAR(60) NOT NULL,
    "userId" TEXT NOT NULL,
    "scopeType" "IntegrationScopeType" NOT NULL,
    "storeId" TEXT,
    "stateHash" VARCHAR(64) NOT NULL,
    "connectionId" TEXT,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "consumedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "IntegrationOAuthState_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "IntegrationProviderCredential_provider_key" ON "IntegrationProviderCredential"("provider");

-- CreateIndex
CREATE INDEX "IntegrationConnection_provider_scopeType_idx" ON "IntegrationConnection"("provider", "scopeType");

-- CreateIndex
CREATE INDEX "IntegrationConnection_storeId_provider_idx" ON "IntegrationConnection"("storeId", "provider");

-- CreateIndex
CREATE INDEX "IntegrationConnection_connectionStatus_idx" ON "IntegrationConnection"("connectionStatus");

-- CreateIndex
CREATE UNIQUE INDEX "IntegrationOAuthState_stateHash_key" ON "IntegrationOAuthState"("stateHash");

-- CreateIndex
CREATE INDEX "IntegrationOAuthState_userId_provider_idx" ON "IntegrationOAuthState"("userId", "provider");

-- CreateIndex
CREATE INDEX "IntegrationOAuthState_expiresAt_idx" ON "IntegrationOAuthState"("expiresAt");

-- Prevent duplicate ACTIVE connections for the same external account in the
-- same scope. Partial indexes because a plain UNIQUE index treats NULL
-- storeIds as distinct and would not constrain BUSINESS connections.
CREATE UNIQUE INDEX "IntegrationConnection_business_active_key"
    ON "IntegrationConnection"("provider", "externalAccountId")
    WHERE "scopeType" = 'BUSINESS' AND "disconnectedAt" IS NULL;

CREATE UNIQUE INDEX "IntegrationConnection_store_active_key"
    ON "IntegrationConnection"("provider", "externalAccountId", "storeId")
    WHERE "scopeType" = 'STORE' AND "disconnectedAt" IS NULL;

-- AddForeignKey
ALTER TABLE "IntegrationConnection" ADD CONSTRAINT "IntegrationConnection_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
