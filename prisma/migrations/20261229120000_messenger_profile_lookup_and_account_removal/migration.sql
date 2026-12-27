-- Messenger one-time profile-name lookup state on identities and the
-- settings-removal archive marker on accounts. Additive only: every column
-- is nullable or has a default, so existing rows are preserved untouched.
-- Removing an account from settings only sets removedAt -- the account row
-- and its captured identities, conversations and messages are never deleted.

-- AlterEnum
CREATE TYPE "CommunicationProfileLookupStatus" AS ENUM ('NOT_ATTEMPTED', 'IN_PROGRESS', 'SUCCEEDED', 'FAILED');

-- AlterTable
ALTER TABLE "CommunicationIdentity" ADD COLUMN "profileLookupStatus" "CommunicationProfileLookupStatus" NOT NULL DEFAULT 'NOT_ATTEMPTED';

-- AlterTable
ALTER TABLE "CommunicationIdentity" ADD COLUMN "profileLookupAttemptedAt" TIMESTAMP(3) WITH TIME ZONE;

-- AlterTable
ALTER TABLE "CommunicationIdentity" ADD COLUMN "profileLookupError" VARCHAR(300);

-- AlterTable
ALTER TABLE "CommunicationAccount" ADD COLUMN "removedAt" TIMESTAMP(3) WITH TIME ZONE;
