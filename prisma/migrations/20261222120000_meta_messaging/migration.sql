-- Meta messaging integration: communication accounts, identities,
-- conversations, messages and attachment metadata. All messaging data lives in
-- these new tables and existing tables are untouched (only Prisma-side inverse
-- relation fields were added to the schema file).

-- CreateEnum
CREATE TYPE "CommunicationPlatform" AS ENUM ('MESSENGER', 'INSTAGRAM', 'WHATSAPP');

-- CreateEnum
CREATE TYPE "CommunicationAccountStatus" AS ENUM ('CONNECTED', 'ERROR', 'DISCONNECTED');

-- CreateEnum
CREATE TYPE "CommunicationDirection" AS ENUM ('INBOUND', 'OUTBOUND');

-- CreateTable
CREATE TABLE "CommunicationAccount" (
    "id" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "platform" "CommunicationPlatform" NOT NULL,
    "externalAccountId" VARCHAR(64) NOT NULL,
    "displayName" VARCHAR(200) NOT NULL,
    "facebookPageId" VARCHAR(64),
    "instagramAccountId" VARCHAR(64),
    "metaBusinessId" VARCHAR(64),
    "encryptedAccessToken" VARCHAR(4000),
    "tokenExpiresAt" TIMESTAMPTZ(3),
    "tokenStatus" VARCHAR(40),
    "connectionStatus" "CommunicationAccountStatus" NOT NULL DEFAULT 'CONNECTED',
    "lastVerifiedAt" TIMESTAMPTZ(3),
    "lastError" VARCHAR(500),
    "metadata" JSONB,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "CommunicationAccount_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommunicationIdentity" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "externalUserId" VARCHAR(64) NOT NULL,
    "customerId" TEXT,
    "displayName" VARCHAR(200),
    "username" VARCHAR(120),
    "metadata" JSONB,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "CommunicationIdentity_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommunicationConversation" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "identityId" TEXT NOT NULL,
    "externalConversationId" VARCHAR(128),
    "verifiedInboxUrl" VARCHAR(1000),
    "orderId" TEXT,
    "lastMessageAt" TIMESTAMPTZ(3),
    "lastMessagePreview" VARCHAR(300),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "CommunicationConversation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommunicationMessage" (
    "id" TEXT NOT NULL,
    "conversationId" TEXT NOT NULL,
    "externalMessageId" VARCHAR(128) NOT NULL,
    "direction" "CommunicationDirection" NOT NULL,
    "senderExternalId" VARCHAR(64) NOT NULL,
    "recipientExternalId" VARCHAR(64) NOT NULL,
    "messageType" VARCHAR(30) NOT NULL DEFAULT 'text',
    "text" VARCHAR(4000),
    "sentAt" TIMESTAMPTZ(3) NOT NULL,
    "orderReference" VARCHAR(60),
    "isSystemReference" BOOLEAN NOT NULL DEFAULT false,
    "orderId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CommunicationMessage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CommunicationAttachment" (
    "id" TEXT NOT NULL,
    "messageId" TEXT NOT NULL,
    "externalAttachmentId" VARCHAR(128),
    "type" VARCHAR(40) NOT NULL,
    "url" VARCHAR(2000),
    "mimeType" VARCHAR(120),
    "filename" VARCHAR(255),
    "sizeBytes" INTEGER,
    "metadata" JSONB,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CommunicationAttachment_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CommunicationAccount_platform_externalAccountId_key" ON "CommunicationAccount"("platform", "externalAccountId");

-- CreateIndex
CREATE INDEX "CommunicationAccount_storeId_platform_idx" ON "CommunicationAccount"("storeId", "platform");

-- CreateIndex
CREATE UNIQUE INDEX "CommunicationIdentity_accountId_externalUserId_key" ON "CommunicationIdentity"("accountId", "externalUserId");

-- CreateIndex
CREATE INDEX "CommunicationIdentity_customerId_idx" ON "CommunicationIdentity"("customerId");

-- CreateIndex
CREATE UNIQUE INDEX "CommunicationConversation_accountId_identityId_key" ON "CommunicationConversation"("accountId", "identityId");

-- CreateIndex
CREATE INDEX "CommunicationConversation_externalConversationId_idx" ON "CommunicationConversation"("externalConversationId");

-- CreateIndex
CREATE INDEX "CommunicationConversation_orderId_idx" ON "CommunicationConversation"("orderId");

-- CreateIndex
CREATE INDEX "CommunicationConversation_lastMessageAt_idx" ON "CommunicationConversation"("lastMessageAt");

-- CreateIndex
CREATE UNIQUE INDEX "CommunicationMessage_conversationId_externalMessageId_key" ON "CommunicationMessage"("conversationId", "externalMessageId");

-- CreateIndex
CREATE INDEX "CommunicationMessage_orderId_idx" ON "CommunicationMessage"("orderId");

-- CreateIndex
CREATE INDEX "CommunicationMessage_orderReference_idx" ON "CommunicationMessage"("orderReference");

-- CreateIndex
CREATE INDEX "CommunicationMessage_sentAt_idx" ON "CommunicationMessage"("sentAt");

-- CreateIndex
CREATE INDEX "CommunicationAttachment_messageId_idx" ON "CommunicationAttachment"("messageId");

-- AddForeignKey
ALTER TABLE "CommunicationAccount" ADD CONSTRAINT "CommunicationAccount_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "Store"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunicationIdentity" ADD CONSTRAINT "CommunicationIdentity_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "CommunicationAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunicationIdentity" ADD CONSTRAINT "CommunicationIdentity_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "Customer"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunicationConversation" ADD CONSTRAINT "CommunicationConversation_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "CommunicationAccount"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunicationConversation" ADD CONSTRAINT "CommunicationConversation_identityId_fkey" FOREIGN KEY ("identityId") REFERENCES "CommunicationIdentity"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunicationConversation" ADD CONSTRAINT "CommunicationConversation_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunicationMessage" ADD CONSTRAINT "CommunicationMessage_conversationId_fkey" FOREIGN KEY ("conversationId") REFERENCES "CommunicationConversation"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunicationMessage" ADD CONSTRAINT "CommunicationMessage_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "Order"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CommunicationAttachment" ADD CONSTRAINT "CommunicationAttachment_messageId_fkey" FOREIGN KEY ("messageId") REFERENCES "CommunicationMessage"("id") ON DELETE CASCADE ON UPDATE CASCADE;
