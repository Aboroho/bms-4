-- Unified conversations: outgoing message lifecycle, WhatsApp account
-- identifiers, messaging-window tracking, history-sync cursors and per-user
-- read state. All changes stay inside the dedicated communication tables.

-- CreateEnum
CREATE TYPE "CommunicationMessageStatus" AS ENUM ('RECEIVED', 'PENDING', 'SENDING', 'SENT', 'DELIVERED', 'READ', 'FAILED');

-- AlterTable: WhatsApp Cloud API identifiers on connected accounts
ALTER TABLE "CommunicationAccount" ADD COLUMN "wabaId" VARCHAR(64);
ALTER TABLE "CommunicationAccount" ADD COLUMN "phoneNumberId" VARCHAR(64);

-- AlterTable: messaging window + history sync on conversations
ALTER TABLE "CommunicationConversation" ADD COLUMN "lastInboundAt" TIMESTAMPTZ(3);
ALTER TABLE "CommunicationConversation" ADD COLUMN "syncCursor" VARCHAR(500);
ALTER TABLE "CommunicationConversation" ADD COLUMN "syncedAt" TIMESTAMPTZ(3);

-- AlterTable: outgoing lifecycle + idempotency + polling cursor on messages
ALTER TABLE "CommunicationMessage" ADD COLUMN "status" "CommunicationMessageStatus" NOT NULL DEFAULT 'RECEIVED';
ALTER TABLE "CommunicationMessage" ADD COLUMN "requestId" VARCHAR(64);
ALTER TABLE "CommunicationMessage" ADD COLUMN "sentByUserId" VARCHAR(64);
ALTER TABLE "CommunicationMessage" ADD COLUMN "sentByName" VARCHAR(150);
ALTER TABLE "CommunicationMessage" ADD COLUMN "failureCode" VARCHAR(60);
ALTER TABLE "CommunicationMessage" ADD COLUMN "failureMessage" VARCHAR(500);
ALTER TABLE "CommunicationMessage" ADD COLUMN "deliveredAt" TIMESTAMPTZ(3);
ALTER TABLE "CommunicationMessage" ADD COLUMN "readAt" TIMESTAMPTZ(3);
ALTER TABLE "CommunicationMessage" ADD COLUMN "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- CreateTable: per-user conversation read cursor
CREATE TABLE "CommunicationReadState" (
    "id" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "userId" VARCHAR(64) NOT NULL,
    "lastReadAt" TIMESTAMPTZ(3) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "CommunicationReadState_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CommunicationMessage_conversationId_requestId_key" ON "CommunicationMessage"("conversationId", "requestId");
CREATE INDEX "CommunicationMessage_conversationId_updatedAt_idx" ON "CommunicationMessage"("conversationId", "updatedAt");
CREATE UNIQUE INDEX "CommunicationReadState_conversationId_userId_key" ON "CommunicationReadState"("conversationId", "userId");
CREATE INDEX "CommunicationReadState_userId_idx" ON "CommunicationReadState"("userId");

-- AddForeignKey
ALTER TABLE "CommunicationReadState" ADD CONSTRAINT "CommunicationReadState_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "CommunicationConversation"("id") ON DELETE CASCADE ON UPDATE CASCADE;
