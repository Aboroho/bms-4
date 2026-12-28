-- Messenger Business Suite inbox item id stored per conversation
-- Additive only. The Graph conversation id and the Business Suite selected item id are different identifiers and are persisted independently
ALTER TABLE "CommunicationConversation" ADD COLUMN "metaInboxSelectedItemId" VARCHAR(64);
