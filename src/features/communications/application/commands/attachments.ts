import 'server-only';

import { prisma } from '@/lib/db';
import { requireResourceStorePermission } from '@/lib/auth/authorize';
import { NotFoundError, ValidationError } from '@/lib/errors';
import { metaGraphApiVersion } from '@/lib/meta-graph-version';
import type { SessionUser } from '@/lib/auth/session';
import {
  extensionForMime,
  INBOUND_HARD_MAX_ATTACHMENT_BYTES,
  OPERATIONAL_MAX_ATTACHMENT_BYTES,
  sniffAttachment,
  validateAttachmentForPlatform,
  type AttachmentKind,
  type AttachmentPlatform,
} from '../../domain/attachment-policy';
import { tryDecryptAccessToken } from './meta-accounts';
import {
  allocateMessageMediaLocation,
  pruneStaleStagedUploads,
  readStorageFile,
  resolveStorageKey,
  saveStagedUpload,
  writeStorageFile,
} from '../../infrastructure/media-storage';

/**
 * Attachment staging (staff → composer) and protected serving/hydration
 * (browser ← stored bytes). All store/permission decisions are resolved
 * here from the database — never from client input.
 */

const GRAPH_BASE = 'https://graph.facebook.com';
const DOWNLOAD_TIMEOUT_MS = 30_000;
const DOWNLOAD_MAX_ATTEMPTS = 3;

export type StagedAttachmentResult = {
  uploadId: string;
  filename: string;
  mimeType: string;
  kind: AttachmentKind;
  sizeBytes: number;
};

/**
 * Validates and stages one staff upload for a conversation. The browser’s
 * declared MIME type is ignored: the real type is sniffed from magic bytes
 * and validated against the conversation platform’s rules. The staged file
 * is bound (in its manifest) to this user + conversation + store; the send
 * command re-checks the binding and re-validates before dispatch.
 */
export async function stageConversationAttachment(
  actor: SessionUser,
  input: { conversationId: string; bytes: Buffer; filename: string },
): Promise<StagedAttachmentResult> {
  const conversation = await prisma.communicationConversation.findUnique({
    where: { id: input.conversationId },
    include: { account: { select: { id: true, storeId: true, platform: true } } },
  });
  if (!conversation) throw new NotFoundError('Conversation');
  requireResourceStorePermission(actor, conversation.account.storeId, 'communications.send');

  if (input.bytes.length === 0) throw new ValidationError('The selected file is empty.');
  if (input.bytes.length > OPERATIONAL_MAX_ATTACHMENT_BYTES) {
    throw new ValidationError(
      `This file is ${(input.bytes.length / (1024 * 1024)).toFixed(1)}MB — attachments are limited to ${Math.round(OPERATIONAL_MAX_ATTACHMENT_BYTES / (1024 * 1024))}MB in the chat.`,
    );
  }
  const sniffed = sniffAttachment(input.bytes, input.filename);
  if (!sniffed) {
    throw new ValidationError('This file type is not supported in chat. Send photos, videos, audio, PDFs or Office documents.');
  }
  const platform = conversation.account.platform as AttachmentPlatform;
  const validation = validateAttachmentForPlatform(platform, sniffed, input.bytes.length);
  if (!validation.ok) throw new ValidationError(validation.reason);

  // Housekeeping: reclaim staging pairs older than an hour (promoted copies
  // live permanently under messages/; staged originals are only needed for
  // the send attempt + idempotent resubmissions shortly after).
  await pruneStaleStagedUploads().catch(() => undefined);
  const manifest = await saveStagedUpload({
    userId: actor.id,
    conversationId: conversation.id,
    storeId: conversation.account.storeId,
    filename: input.filename,
    mimeType: validation.mimeType,
    kind: validation.kind,
    extension: extensionForMime(validation.mimeType),
    bytes: input.bytes,
  });
  return {
    uploadId: manifest.uploadId,
    filename: manifest.filename,
    mimeType: manifest.mimeType,
    kind: manifest.kind,
    sizeBytes: manifest.sizeBytes,
  };
}

export type ServedAttachment = {
  bytes: Buffer;
  mimeType: string;
  filename: string;
  /** 'inline' for media the UI renders in place; 'attachment' forces download. */
  disposition: 'inline' | 'attachment';
};

type AttachmentWithContext = {
  id: string;
  messageId: string;
  type: string;
  url: string | null;
  storageKey: string | null;
  externalAttachmentId: string | null;
  mimeType: string | null;
  filename: string | null;
  sizeBytes: number | null;
  message: {
    conversation: {
      account: {
        id: string;
        platform: string;
        storeId: string;
        encryptedAccessToken: string | null;
      };
    };
  };
};

async function loadAttachmentForServing(attachmentId: string): Promise<AttachmentWithContext> {
  const row = await prisma.communicationAttachment.findUnique({
    where: { id: attachmentId },
    select: {
      id: true,
      messageId: true,
      type: true,
      url: true,
      storageKey: true,
      externalAttachmentId: true,
      mimeType: true,
      filename: true,
      sizeBytes: true,
      message: {
        select: {
          conversation: {
            select: {
              account: { select: { id: true, platform: true, storeId: true, encryptedAccessToken: true } },
            },
          },
        },
      },
    },
  });
  if (!row) throw new NotFoundError('Attachment');
  return row as AttachmentWithContext;
}

/**
 * Loads an attachment for the protected media endpoint after verifying the
 * caller may view chat history in the account’s store. Stored bytes are
 * streamed directly; when `storageKey` is missing (legacy/webhook-created
 * rows), the binary is lazily hydrated from the platform reference first,
 * persisted durably, and only then served.
 */
export async function loadAttachmentForUser(actor: SessionUser, attachmentId: string): Promise<ServedAttachment> {
  const attachment = await loadAttachmentForServing(attachmentId);
  requireResourceStorePermission(actor, attachment.message.conversation.account.storeId, 'communications.history.view');

  const fresh = attachment.storageKey ? await readStorageFile(attachment.storageKey) : null;
  if (fresh) {
    return toServed(fresh, attachment);
  }
  await hydrateAttachmentFromPlatform(attachment);
  const reloaded = await loadAttachmentForServing(attachmentId);
  const bytes = reloaded.storageKey ? await readStorageFile(reloaded.storageKey) : null;
  if (!bytes) {
    throw new ValidationError('This attachment is not available yet. It may still be downloading from the sender’s platform — try again shortly.');
  }
  return toServed(bytes, reloaded);
}

function toServed(bytes: Buffer, attachment: AttachmentWithContext): ServedAttachment {
  const mimeType = attachment.mimeType ?? sniffAttachment(bytes, attachment.filename)?.mimeType ?? 'application/octet-stream';
  const kind = attachment.type.toLowerCase();
  const inline = mimeType.startsWith('image/') || mimeType.startsWith('video/') || mimeType.startsWith('audio/') || mimeType === 'application/pdf';
  return {
    bytes,
    mimeType,
    filename: attachment.filename ?? `file.${extensionForMime(mimeType)}`,
    disposition: inline || kind === 'image' || kind === 'video' || kind === 'audio' ? 'inline' : 'attachment',
  };
}

/**
 * Best-effort background hydration for newly received webhook attachments.
 * Failures are silent by design: the protected media endpoint retries
 * lazily on first view, and WhatsApp media ids remain resolvable for days.
 */
export async function hydrateAttachmentsForMessage(messageId: string): Promise<void> {
  const attachments = await prisma.communicationAttachment.findMany({
    where: { messageId, storageKey: null },
    select: { id: true },
  });
  for (const { id } of attachments) {
    try {
      const attachment = await loadAttachmentForServing(id);
      await hydrateAttachmentFromPlatform(attachment);
    } catch {
      // best-effort — lazy hydration on serve covers this
    }
  }
}

async function fetchWithTimeout(url: string, init: RequestInit): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DOWNLOAD_TIMEOUT_MS);
  try {
    return await fetch(url, { ...init, signal: controller.signal, cache: 'no-store' });
  } finally {
    clearTimeout(timer);
  }
}

async function fetchBinaryWithRetries(url: string, headers: Record<string, string>): Promise<Buffer> {
  let lastError: unknown = null;
  for (let attempt = 1; attempt <= DOWNLOAD_MAX_ATTEMPTS; attempt += 1) {
    try {
      const response = await fetchWithTimeout(url, { headers });
      if (!response.ok) {
        if (response.status >= 500 && attempt < DOWNLOAD_MAX_ATTEMPTS) continue;
        throw new Error(`media download failed (${response.status})`);
      }
      const declared = Number(response.headers.get('content-length') ?? '0');
      if (declared > INBOUND_HARD_MAX_ATTACHMENT_BYTES) {
        throw new Error('media exceeds the maximum size');
      }
      const buffer = Buffer.from(await response.arrayBuffer());
      if (buffer.length > INBOUND_HARD_MAX_ATTACHMENT_BYTES) throw new Error('media exceeds the maximum size');
      return buffer;
    } catch (error) {
      lastError = error;
      if (attempt < DOWNLOAD_MAX_ATTEMPTS) {
        await new Promise((resolve) => setTimeout(resolve, 400 * attempt));
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error('media download failed');
}

/**
 * Trusted Meta CDN hosts for media download URLs. WhatsApp hands out
 * lookaside.fbsbx.com links; Messenger/Instagram signed URLs live on the
 * fbcdn/facebook/instagram infrastructure.
 */
const TRUSTED_MEDIA_HOSTS = ['.fbcdn.net', '.facebook.com', '.cdninstagram.com', '.instagram.com', '.fbsbx.com'];

function isTrustedProviderUrl(rawUrl: string): boolean {
  try {
    const url = new URL(rawUrl);
    if (url.protocol !== 'https:') return false;
    return TRUSTED_MEDIA_HOSTS.some((suffix) => url.hostname === suffix.slice(1) || url.hostname.endsWith(suffix));
  } catch {
    return false;
  }
}

/**
 * Downloads the binary for one attachment row from its platform reference,
 * validates it (sniff + size), persists it durably and stamps the row.
 * Meta media URLs are temporary transport only — they never reach the
 * browser and are not stored as the rendering source.
 *
 * - WhatsApp: resolve the media id (`GET /{media-id}` with the WABA token →
 *   temporary URL) then download that URL with the same token. The account
 *   is the conversation’s own account (resolved by phone_number_id at
 *   webhook time), so tokens can never cross accounts.
 * - Messenger/Instagram: fetch the signed CDN URL (trusted hosts only).
 */
export async function hydrateAttachmentFromPlatform(attachment: AttachmentWithContext): Promise<void> {
  const fresh = attachment.storageKey ? await readStorageFile(attachment.storageKey) : null;
  if (fresh) return;

  const platform = attachment.message.conversation.account.platform as AttachmentPlatform;
  let bytes: Buffer;

  if (platform === 'WHATSAPP') {
    const mediaId = attachment.externalAttachmentId;
    if (!mediaId) throw new Error('whatsapp attachment has no media id');
    const { token } = tryDecryptAccessToken(attachment.message.conversation.account.encryptedAccessToken);
    if (!token) throw new Error('whatsapp account token unavailable');
    const version = metaGraphApiVersion();
    const metaResponse = await fetchWithTimeout(`${GRAPH_BASE}/${version}/${encodeURIComponent(mediaId)}`, {
      headers: { authorization: `Bearer ${token}` },
    });
    if (!metaResponse.ok) throw new Error(`whatsapp media lookup failed (${metaResponse.status})`);
    const meta = (await metaResponse.json().catch(() => null)) as { url?: unknown; mime_type?: unknown } | null;
    if (!meta || typeof meta.url !== 'string' || !isTrustedProviderUrl(meta.url)) {
      throw new Error('whatsapp media lookup returned no trusted url');
    }
    bytes = await fetchBinaryWithRetries(meta.url, { authorization: `Bearer ${token}` });
  } else {
    const url = attachment.url;
    if (!url || !isTrustedProviderUrl(url)) throw new Error('attachment url is missing or untrusted');
    bytes = await fetchBinaryWithRetries(url, {});
  }

  const sniffed = sniffAttachment(bytes, attachment.filename);
  if (!sniffed) throw new Error('downloaded media failed content validation');
  const validation = validateAttachmentForPlatform(platform, sniffed, bytes.length, INBOUND_HARD_MAX_ATTACHMENT_BYTES);
  if (!validation.ok) {
    // Inbound media from the customer must render even when it exceeds OUR
    // outbound platform caps (e.g. a 30MB phone video) — the hard inbound
    // ceiling already bounded the download. Only the sniff matters here.
    if (bytes.length > INBOUND_HARD_MAX_ATTACHMENT_BYTES) throw new Error('downloaded media exceeds the maximum size');
  }

  const location = await allocateMessageMediaLocation(attachment.messageId, extensionForMime(validation.ok ? validation.mimeType : sniffed.mimeType));
  await writeStorageFile(location.absolutePath, bytes);
  if (!resolveStorageKey(location.storageKey)) throw new Error('resolved storage path escaped the storage root');

  await prisma.communicationAttachment.update({
    where: { id: attachment.id },
    data: {
      storageKey: location.storageKey,
      mimeType: attachment.mimeType ?? sniffed.mimeType,
      sizeBytes: bytes.length,
      filename: attachment.filename ?? `attachment.${extensionForMime(sniffed.mimeType)}`,
    },
  });
}
