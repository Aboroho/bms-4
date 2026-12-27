-- Reply-to-message relationship on CommunicationMessage. Additive only:
-- every new column is nullable, so existing rows are preserved untouched.
-- The foreign key uses ON DELETE SET NULL so removing an original message
-- can never cascade-delete the replies that quote it and the snapshot columns
-- keep the quoted preview renderable on their own.

-- AlterTable
ALTER TABLE "CommunicationMessage" ADD COLUMN "replyToMessageId" VARCHAR(64);

-- AlterTable
ALTER TABLE "CommunicationMessage" ADD COLUMN "replyToExternalId" VARCHAR(128);

-- AlterTable
ALTER TABLE "CommunicationMessage" ADD COLUMN "replyToSenderName" VARCHAR(150);

-- AlterTable
ALTER TABLE "CommunicationMessage" ADD COLUMN "replyToPreviewText" VARCHAR(300);

-- AlterTable
ALTER TABLE "CommunicationMessage" ADD COLUMN "replyToMessageType" VARCHAR(30);

-- CreateIndex
CREATE INDEX "CommunicationMessage_replyToMessageId_idx" ON "CommunicationMessage"("replyToMessageId");

-- AddForeignKey
ALTER TABLE "CommunicationMessage" ADD CONSTRAINT "CommunicationMessage_replyToMessageId_fkey" FOREIGN KEY ("replyToMessageId") REFERENCES "CommunicationMessage"("id") ON DELETE SET NULL ON UPDATE CASCADE;
