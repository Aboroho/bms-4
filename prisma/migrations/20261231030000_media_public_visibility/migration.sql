-- Explicit public/private visibility for media assets. Every existing asset
-- stays PRIVATE (anonymous serving is opt-in per asset) and no files are
-- moved, rewritten or duplicated. References and aliases are untouched.
CREATE TYPE "MediaVisibility" AS ENUM ('PRIVATE', 'PUBLIC');

-- AlterTable
ALTER TABLE "MediaAsset" ADD COLUMN "visibility" "MediaVisibility" NOT NULL DEFAULT 'PRIVATE';
