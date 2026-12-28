-- Central media library: folders, assets, references and URL aliases
-- Additive only. No existing table or stored file is modified by this migration
CREATE TYPE "MediaStorageProvider" AS ENUM ('LOCAL', 'S3');

CREATE TABLE "MediaFolder" (
    "id" TEXT NOT NULL,
    "name" VARCHAR(200) NOT NULL,
    "parentId" TEXT,
    "path" VARCHAR(1000) NOT NULL,
    "createdById" VARCHAR(64),
    "updatedById" VARCHAR(64),
    "deletedAt" TIMESTAMPTZ(3),
    "deletedById" VARCHAR(64),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "MediaFolder_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "MediaAsset" (
    "id" TEXT NOT NULL,
    "folderId" TEXT,
    "originalFilename" VARCHAR(300) NOT NULL,
    "filename" VARCHAR(300) NOT NULL,
    "storageKey" VARCHAR(1000) NOT NULL,
    "extension" VARCHAR(20) NOT NULL,
    "mimeType" VARCHAR(150) NOT NULL,
    "sizeBytes" INTEGER NOT NULL,
    "checksum" VARCHAR(64) NOT NULL,
    "altText" VARCHAR(500),
    "storageProvider" "MediaStorageProvider" NOT NULL DEFAULT 'LOCAL',
    "deletedAt" TIMESTAMPTZ(3),
    "deletedById" VARCHAR(64),
    "createdById" VARCHAR(64),
    "updatedById" VARCHAR(64),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,
    CONSTRAINT "MediaAsset_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "MediaReference" (
    "id" TEXT NOT NULL,
    "assetId" TEXT NOT NULL,
    "sourceType" VARCHAR(60) NOT NULL,
    "sourceId" VARCHAR(100) NOT NULL,
    "fieldName" VARCHAR(80) NOT NULL,
    "url" VARCHAR(1000) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MediaReference_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "MediaAlias" (
    "id" TEXT NOT NULL,
    "legacyKey" VARCHAR(1000) NOT NULL,
    "assetId" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "MediaAlias_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "MediaFolder_path_key" ON "MediaFolder"("path");
CREATE INDEX "MediaFolder_parentId_idx" ON "MediaFolder"("parentId");
CREATE INDEX "MediaFolder_deletedAt_idx" ON "MediaFolder"("deletedAt");
CREATE UNIQUE INDEX "MediaAsset_storageKey_key" ON "MediaAsset"("storageKey");
CREATE INDEX "MediaAsset_folderId_deletedAt_idx" ON "MediaAsset"("folderId", "deletedAt");
CREATE INDEX "MediaAsset_deletedAt_idx" ON "MediaAsset"("deletedAt");
CREATE INDEX "MediaAsset_mimeType_idx" ON "MediaAsset"("mimeType");
CREATE UNIQUE INDEX "MediaReference_assetId_sourceType_sourceId_fieldName_url_key" ON "MediaReference"("assetId", "sourceType", "sourceId", "fieldName", "url");
CREATE INDEX "MediaReference_sourceType_sourceId_idx" ON "MediaReference"("sourceType", "sourceId");
CREATE INDEX "MediaReference_assetId_idx" ON "MediaReference"("assetId");
CREATE UNIQUE INDEX "MediaAlias_legacyKey_key" ON "MediaAlias"("legacyKey");
CREATE INDEX "MediaAlias_assetId_idx" ON "MediaAlias"("assetId");

ALTER TABLE "MediaFolder" ADD CONSTRAINT "MediaFolder_parentId_fkey" FOREIGN KEY ("parentId") REFERENCES "MediaFolder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "MediaAsset" ADD CONSTRAINT "MediaAsset_folderId_fkey" FOREIGN KEY ("folderId") REFERENCES "MediaFolder"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "MediaReference" ADD CONSTRAINT "MediaReference_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "MediaAsset"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "MediaAlias" ADD CONSTRAINT "MediaAlias_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "MediaAsset"("id") ON DELETE CASCADE ON UPDATE CASCADE;
