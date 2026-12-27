-- Durable internal storage reference for chat attachments.
-- Meta media URLs are temporary and downloaded or staged binaries are
-- persisted under UPLOAD_DIR referenced by this relative key.
-- Null means not yet persisted (the protected media endpoint lazily
-- hydrates from the platform reference). Additive and nullable so
-- existing rows keep working unchanged.

ALTER TABLE "CommunicationAttachment" ADD COLUMN "storageKey" VARCHAR(500);
