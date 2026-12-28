import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createTestClient } from './setup';
import { createStore, createUserContext, resetDatabase } from '../helpers/factories';
import type { SessionUser } from '@/lib/auth/session';
import { connectMetaAccounts } from '@/features/communications/application/commands/meta-accounts';
import { connectWhatsAppAccount } from '@/features/communications/application/commands/whatsapp-account';
import { sendConversationMessage, retryFailedMessage } from '@/features/communications/application/commands/send-message';
import {
  stageConversationAttachment,
  loadAttachmentForUser,
  hydrateAttachmentsForMessage,
} from '@/features/communications/application/commands/attachments';
import { processMetaWebhookEvents, processSingleEvent } from '@/features/communications/application/workflows/process-meta-webhook';
import { conversationMessages } from '@/features/communications/application/queries/conversations';
import { loadStagedUpload, readStorageFile } from '@/features/communications/infrastructure/media-storage';
import {
  MessagingSendError,
  type MessagingAdapterSet,
  type SendAttachmentParams,
} from '@/features/communications/infrastructure/messaging/adapters';
import type { MetaGraphClient } from '@/features/communications/infrastructure/meta-graph';
import type { NormalizedMessageEvent } from '@/features/communications/domain/webhook-normalize';
import { ForbiddenError, NotFoundError, ValidationError } from '@/lib/errors';

/*
 * Chat attachments against the real database with ALL Meta interactions
 * mocked (adapter set + global fetch for media downloads). Covers staging
 * validation/permissions, outbound send fan-out (WhatsApp caption-on-media
 * vs Messenger caption-as-text), idempotency, definitive/ambiguous failure
 * + safe retry from stored originals, cross-conversation/store misuse,
 * protected serving permissions, and WhatsApp/Messenger inbound hydration
 * from platform references (media-id recovery + trusted-host enforcement).
 */

let prisma: PrismaClient;
let admin: SessionUser;
let viewerA: SessionUser;
let storeA: string;
let storeB: string;
let uploadDir: string;
let previousUploadDir: string | undefined;

const PAGE_A = 'page-111';
const WA_PHONE_ID = '109876543210987';
const WABA_ID = '1029384756102938';

const PNG_BYTES = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 7)]);
const EXE_BYTES = Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00]);
const BIG_WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP'), Buffer.alloc(600 * 1024, 1)]);

function mockGraphClient(overrides: Partial<MetaGraphClient> = {}): MetaGraphClient {
  const configuredAppId = () => process.env.META_APP_ID ?? 'mock-meta-app';
  return {
    exchangeCodeForToken: async () => ({ accessToken: 'mock-user-token', expiresIn: 3600 }),
    fetchPageCandidates: async () => ({ candidates: [], truncated: false, pagesWithoutToken: 0 }),
    fetchPageDetails: async ({ pageId }) => ({ pageId, name: 'Mock Page', category: null, instagramAccountId: null, instagramUsername: null, businessId: null }),
    debugToken: async () => ({
      isValid: true,
      appId: configuredAppId(),
      type: 'PAGE',
      scopes: ['pages_show_list', 'pages_messaging', 'pages_manage_metadata'],
      expiresAt: null,
      userId: null,
    }),
    subscribePageWebhooks: async () => undefined,
    fetchPageAppSubscriptions: async () => [{ appId: configuredAppId(), subscribedFields: ['messages', 'message_echoes'] }],
    testConnection: async () => ({ name: 'Verified Page' }),
    fetchMessengerUserProfile: async () => ({ firstName: null, lastName: null, name: null }),
    resolveConversationId: async () => ({ conversationId: 't_thread_1', metaInboxSelectedItemId: null, error: null }),
    fetchConversationMessages: async () => ({ messages: [], beforeCursor: null, afterCursor: null }),
    verifyWhatsAppNumber: async () => ({ displayPhoneNumber: '+8801700000000', verifiedName: 'Durponia BD' }),
    subscribeWabaWebhooks: async () => undefined,
    fetchWhatsAppPhoneNumbers: async () => ({ numbers: [{ id: WA_PHONE_ID, displayPhoneNumber: '+8801700000000', verifiedName: 'Durponia BD' }], truncated: false }),
    fetchWabaAppSubscriptions: async () => [{ appId: configuredAppId() }],
    ...overrides,
  };
}

type RecordedCall = { platform: string; kind: 'text' | 'attachment'; text?: string | null; params?: SendAttachmentParams };

function recordingAdapters(
  handlers: Partial<Record<'MESSENGER' | 'INSTAGRAM' | 'WHATSAPP', { sendAttachment?: (p: SendAttachmentParams) => Promise<{ externalMessageId: string; status: 'SENT'; providerAttachmentId?: string | null }>; sendText?: (text: string) => Promise<{ externalMessageId: string; status: 'SENT' }> }>> = {},
): { adapters: MessagingAdapterSet; calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const make = (platform: 'MESSENGER' | 'INSTAGRAM' | 'WHATSAPP') => ({
    platform,
    sendText: async (p: { text: string }) => {
      calls.push({ platform, kind: 'text', text: p.text });
      if (handlers[platform]?.sendText) return handlers[platform]!.sendText!(p.text);
      return { externalMessageId: `${platform.toLowerCase()}-text-${calls.length}`, status: 'SENT' as const };
    },
    sendAttachment: async (p: SendAttachmentParams) => {
      calls.push({ platform, kind: 'attachment', params: p });
      if (handlers[platform]?.sendAttachment) return handlers[platform]!.sendAttachment!(p);
      return { externalMessageId: `${platform.toLowerCase()}-att-${calls.length}`, status: 'SENT' as const, providerAttachmentId: `provider-${calls.length}` };
    },
    ...(platform === 'WHATSAPP' ? { sendTemplate: async () => ({ externalMessageId: 'wamid.tpl', status: 'SENT' as const }) } : {}),
  });
  return {
    adapters: { MESSENGER: make('MESSENGER'), INSTAGRAM: make('INSTAGRAM'), WHATSAPP: make('WHATSAPP') } as MessagingAdapterSet,
    calls,
  };
}

async function connectPage(storeId: string, pageId = PAGE_A) {
  await connectMetaAccounts(
    admin,
    storeId,
    [{ platform: 'MESSENGER', externalAccountId: pageId, displayName: 'Durponia BD', facebookPageId: pageId, instagramAccountId: null, accessToken: 'page-token-123' }],
    { graphClient: mockGraphClient() },
  );
}

async function connectWhatsApp() {
  await connectWhatsAppAccount(
    admin,
    storeA,
    { wabaId: WABA_ID, phoneNumberId: WA_PHONE_ID, displayName: 'Store WA', accessToken: 'wa-system-token-123' },
    { graphClient: mockGraphClient() },
  );
}

function messengerInbound(psid: string, mid: string, attachments: NormalizedMessageEvent['attachments'] = []): NormalizedMessageEvent {
  return {
    accountExternalId: PAGE_A,
    platform: 'MESSENGER',
    externalMessageId: mid,
    direction: 'INBOUND',
    senderExternalId: psid,
    recipientExternalId: PAGE_A,
    customerExternalId: psid,
    customerDisplayName: 'Rahim Uddin',
    text: attachments.length ? null : 'Hello',
    messageType: attachments.length ? 'image' : 'text',
    sentAt: new Date(),
    attachments,
    replyToExternalMessageId: null,
  };
}

function whatsAppInbound(waId: string, mid: string, attachments: NormalizedMessageEvent['attachments'] = [], text: string | null = 'Hello'): NormalizedMessageEvent {
  return {
    accountExternalId: WA_PHONE_ID,
    platform: 'WHATSAPP',
    externalMessageId: mid,
    direction: 'INBOUND',
    senderExternalId: waId,
    recipientExternalId: WA_PHONE_ID,
    customerExternalId: waId,
    customerDisplayName: 'Karim',
    text,
    messageType: attachments.length ? attachments[0]!.type : 'text',
    sentAt: new Date(),
    attachments,
    replyToExternalMessageId: null,
  };
}

async function messengerConversation(psid = 'psid-1') {
  await connectPage(storeA);
  await processMetaWebhookEvents([messengerInbound(psid, `m-seed-${psid}`)]);
  return prisma.communicationConversation.findFirstOrThrow({ where: { identity: { externalUserId: psid } } });
}

async function whatsAppConversation(waId = '8801712345678') {
  await connectWhatsApp();
  await processMetaWebhookEvents([whatsAppInbound(waId, `wamid-seed-${waId}`)]);
  return prisma.communicationConversation.findFirstOrThrow({ where: { identity: { externalUserId: waId } } });
}

beforeAll(async () => {
  prisma = createTestClient();
  process.env.META_APP_ID = 'test-app-id';
  process.env.META_APP_SECRET = 'test-app-secret';
  process.env.META_WEBHOOK_VERIFY_TOKEN = 'test-verify-token';
  previousUploadDir = process.env.UPLOAD_DIR;
  uploadDir = await fs.mkdtemp(path.join(os.tmpdir(), 'bms-chat-att-'));
  process.env.UPLOAD_DIR = uploadDir;
});

afterAll(async () => {
  if (previousUploadDir === undefined) delete process.env.UPLOAD_DIR;
  else process.env.UPLOAD_DIR = previousUploadDir;
  await fs.rm(uploadDir, { recursive: true, force: true }).catch(() => undefined);
  await prisma.$disconnect();
});

beforeEach(async () => {
  vi.unstubAllGlobals();
  await resetDatabase(prisma);
  admin = (await createUserContext(prisma, { isSuperAdmin: true })) as SessionUser;
  storeA = (await createStore(prisma, 'Store A')).id;
  storeB = (await createStore(prisma, 'Store B')).id;
  viewerA = (await createUserContext(prisma, {
    storePermissions: ['communications.history.view', 'communications.send'],
    storeIds: [storeA],
  })) as SessionUser;
});

async function stagePng(conversationId: string, by = admin) {
  return stageConversationAttachment(by, { conversationId, bytes: PNG_BYTES, filename: 'photo.png' });
}

describe('stageConversationAttachment (dedicated upload validation)', () => {
  it('stages a valid image bound to the user, conversation and store', async () => {
    const conversation = await messengerConversation();
    const staged = await stagePng(conversation.id, viewerA);
    expect(staged).toMatchObject({ filename: 'photo.png', mimeType: 'image/png', kind: 'image', sizeBytes: PNG_BYTES.length });
    const loaded = await loadStagedUpload(staged.uploadId);
    expect(loaded?.bytes.equals(PNG_BYTES)).toBe(true);
    expect(loaded?.conversationId).toBe(conversation.id);
    expect(loaded?.storeId).toBe(storeA);
    expect(loaded?.userId).toBe(viewerA.id);
  });

  it('rejects an executable renamed as a photo (magic bytes win)', async () => {
    const conversation = await messengerConversation();
    await expect(stageConversationAttachment(admin, { conversationId: conversation.id, bytes: EXE_BYTES, filename: 'photo.png' })).rejects.toBeInstanceOf(ValidationError);
  });

  it('rejects a file over the operational cap', async () => {
    const conversation = await messengerConversation();
    const huge = Buffer.alloc(26 * 1024 * 1024, 3);
    PNG_BYTES.copy(huge);
    await expect(stageConversationAttachment(admin, { conversationId: conversation.id, bytes: huge, filename: 'big.png' })).rejects.toBeInstanceOf(ValidationError);
  });

  it('enforces WhatsApp sticker limits (WEBP > 500KB is not a regular image)', async () => {
    const conversation = await whatsAppConversation();
    await expect(stageConversationAttachment(admin, { conversationId: conversation.id, bytes: BIG_WEBP, filename: 'sticker.webp' })).rejects.toBeInstanceOf(
      ValidationError,
    );
  });

  it('refuses staging without communications.send in the account store (cross-store)', async () => {
    const conversation = await messengerConversation();
    const outsider = (await createUserContext(prisma, {
      storePermissions: ['communications.send'],
      storeIds: [storeB],
    })) as SessionUser;
    await expect(stagePng(conversation.id, outsider)).rejects.toBeInstanceOf(ForbiddenError);
  });

  it('404s for an unknown conversation', async () => {
    await expect(stageConversationAttachment(admin, { conversationId: 'no-such-conversation', bytes: PNG_BYTES, filename: 'p.png' })).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe('sending attachments (fan-out per attachment)', () => {
  it('Messenger: caption goes as its own text first, then the attachment; durable rows + files persist', async () => {
    const conversation = await messengerConversation();
    const staged = await stagePng(conversation.id);
    const { adapters, calls } = recordingAdapters();
    const result = await sendConversationMessage(
      admin,
      { conversationId: conversation.id, requestId: 'att-req-msgr-1', text: 'Here is the photo', attachments: [{ uploadId: staged.uploadId }] },
      { adapters },
    );
    expect(result.messages).toHaveLength(2);
    expect(calls.map((c) => c.kind)).toEqual(['text', 'attachment']);
    expect(calls[0]?.text).toBe('Here is the photo');
    expect(calls[1]?.params).toMatchObject({ filename: 'photo.png', mimeType: 'image/png', kind: 'image' });
    expect(Buffer.from(calls[1]!.params!.bytes).equals(PNG_BYTES)).toBe(true);

    const payload = await conversationMessages(admin, conversation.id, {});
    const outbound = payload.messages.filter((m) => m.direction === 'OUTBOUND');
    expect(outbound).toHaveLength(2);
    const withAttachment = outbound.find((m) => m.attachments.length > 0)!;
    expect(withAttachment.attachments[0]).toMatchObject({ type: 'image', filename: 'photo.png', mimeType: 'image/png' });
    expect(withAttachment.attachments[0]?.url).toBe(`/api/communications/attachments/${withAttachment.attachments[0]!.id}`);
    const row = await prisma.communicationAttachment.findUniqueOrThrow({ where: { id: withAttachment.attachments[0]!.id } });
    expect(row.storageKey).toBeTruthy();
    expect(row.externalAttachmentId).toBeTruthy();
    const bytes = await readStorageFile(row.storageKey!);
    expect(bytes?.equals(PNG_BYTES)).toBe(true);
  });

  it('WhatsApp: caption rides on the image message (single provider call)', async () => {
    const conversation = await whatsAppConversation();
    const staged = await stagePng(conversation.id);
    const { adapters, calls } = recordingAdapters();
    const result = await sendConversationMessage(
      admin,
      { conversationId: conversation.id, requestId: 'att-req-wa-1', text: 'Product photo', attachments: [{ uploadId: staged.uploadId }] },
      { adapters },
    );
    expect(result.messages).toHaveLength(1);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.kind).toBe('attachment');
    expect(calls[0]?.params?.caption).toBe('Product photo');

    const payload = await conversationMessages(admin, conversation.id, {});
    const outbound = payload.messages.filter((m) => m.direction === 'OUTBOUND');
    expect(outbound).toHaveLength(1);
    expect(outbound[0]?.text).toBe('Product photo');
    expect(outbound[0]?.messageType).toBe('image');
  });

  it('is idempotent: resubmitting the same attempt never re-sends a unit', async () => {
    const conversation = await messengerConversation();
    const staged = await stagePng(conversation.id);
    const { adapters, calls } = recordingAdapters();
    const input = { conversationId: conversation.id, requestId: 'att-req-idem-1', text: null, attachments: [{ uploadId: staged.uploadId }] };
    const first = await sendConversationMessage(admin, input, { adapters });
    expect(first.duplicate).toBe(false);
    expect(calls).toHaveLength(1);
    const second = await sendConversationMessage(admin, input, { adapters });
    expect(second.duplicate).toBe(true);
    expect(calls).toHaveLength(1);
    const count = await prisma.communicationMessage.count({ where: { conversationId: conversation.id, direction: 'OUTBOUND' } });
    expect(count).toBe(1);
  });

  it('refuses a staged file bound to another conversation or another user', async () => {
    const conversation = await messengerConversation('psid-1');
    const other = await messengerConversation('psid-2');
    const staged = await stagePng(conversation.id);
    const { adapters, calls } = recordingAdapters();
    await expect(
      sendConversationMessage(admin, { conversationId: other.id, requestId: 'att-req-x-1', attachments: [{ uploadId: staged.uploadId }] }, { adapters }),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      sendConversationMessage(viewerA, { conversationId: conversation.id, requestId: 'att-req-x-2', attachments: [{ uploadId: staged.uploadId }] }, { adapters }),
    ).rejects.toBeInstanceOf(ValidationError);
    expect(calls).toHaveLength(0);
  });

  it('attempts attachments past the closed WhatsApp window instead of pre-blocking them', async () => {
    const conversation = await whatsAppConversation('8801999888777');
    const staged = await stagePng(conversation.id);
    await prisma.communicationConversation.update({ where: { id: conversation.id }, data: { lastInboundAt: new Date(Date.now() - 30 * 3600 * 1000) } });
    const { adapters, calls } = recordingAdapters();
    const result = await sendConversationMessage(admin, { conversationId: conversation.id, requestId: 'att-req-wa-late', attachments: [{ uploadId: staged.uploadId }] }, { adapters });
    expect(result.message.status).toBe('SENT');
    expect(calls).toHaveLength(1);
    expect(calls[0]?.kind).toBe('attachment');
    const outbound = await prisma.communicationMessage.count({ where: { conversationId: conversation.id, direction: 'OUTBOUND' } });
    expect(outbound).toBe(1);
  });
});

describe('attachment failure + safe retry from stored originals', () => {
  it('definitive refusal keeps the stored file; retry re-uploads it as a new linked attempt', async () => {
    const conversation = await messengerConversation();
    const staged = await stagePng(conversation.id);
    let attempts = 0;
    const { adapters, calls } = recordingAdapters({
      MESSENGER: {
        sendAttachment: async () => {
          attempts += 1;
          if (attempts === 1) throw new MessagingSendError('100', '(#100) Invalid attachment');
          return { externalMessageId: 'm-retry-ok', status: 'SENT' as const, providerAttachmentId: 'provider-retry' };
        },
      },
    });
    const result = await sendConversationMessage(
      admin,
      { conversationId: conversation.id, requestId: 'att-req-fail-1', attachments: [{ uploadId: staged.uploadId }] },
      { adapters },
    );
    expect(result.message.status).toBe('FAILED');
    const failedId = result.message.id;

    const retry = await retryFailedMessage(admin, failedId, { adapters });
    expect(retry.message.status).toBe('SENT');
    expect(attempts).toBe(2);
    const retriedRow = await prisma.communicationMessage.findUniqueOrThrow({ where: { id: retry.message.id } });
    expect(retriedRow.retriedFromMessageId).toBe(failedId);
    expect(Buffer.from(calls[calls.length - 1]!.params!.bytes).equals(PNG_BYTES)).toBe(true);
  });

  it('ambiguous failure reconciles before resending: confirmation required, then explicit confirm resends', async () => {
    const conversation = await messengerConversation();
    const staged = await stagePng(conversation.id);
    let attempts = 0;
    const { adapters } = recordingAdapters({
      MESSENGER: {
        sendAttachment: async () => {
          attempts += 1;
          if (attempts === 1) throw new Error('socket hang up');
          return { externalMessageId: 'm-amb-ok', status: 'SENT' as const, providerAttachmentId: 'provider-amb' };
        },
      },
    });
    const result = await sendConversationMessage(
      admin,
      { conversationId: conversation.id, requestId: 'att-req-amb-1', attachments: [{ uploadId: staged.uploadId }] },
      { adapters },
    );
    expect(result.message.status).toBe('FAILED');
    const failed = await prisma.communicationMessage.findUniqueOrThrow({ where: { id: result.message.id } });
    expect(failed.failureCode).toBe('OUTCOME_UNKNOWN');

    const firstRetry = await retryFailedMessage(admin, failed.id, { adapters });
    expect(firstRetry.needsConfirmation).toBe(true);
    expect(attempts).toBe(1);

    const confirmed = await retryFailedMessage(admin, failed.id, { adapters, confirmAmbiguous: true });
    expect(confirmed.message.status).toBe('SENT');
    expect(attempts).toBe(2);
  });
});

describe('protected media serving', () => {
  async function sentAttachment(conversationId: string) {
    const staged = await stagePng(conversationId);
    const { adapters } = recordingAdapters();
    await sendConversationMessage(admin, { conversationId, requestId: `att-req-serve-${conversationId.slice(0, 6)}`, attachments: [{ uploadId: staged.uploadId }] }, { adapters });
    return prisma.communicationAttachment.findFirstOrThrow({ where: { message: { conversationId } } });
  }

  it('serves stored bytes to a user with history.view in the account store', async () => {
    const conversation = await messengerConversation();
    const attachment = await sentAttachment(conversation.id);
    const served = await loadAttachmentForUser(viewerA, attachment.id);
    expect(served.bytes.equals(PNG_BYTES)).toBe(true);
    expect(served.mimeType).toBe('image/png');
    expect(served.filename).toBe('photo.png');
    expect(served.disposition).toBe('inline');
  });

  it('refuses cross-store and permissionless users', async () => {
    const conversation = await messengerConversation();
    const attachment = await sentAttachment(conversation.id);
    const outsider = (await createUserContext(prisma, {
      storePermissions: ['communications.history.view', 'communications.send'],
      storeIds: [storeB],
    })) as SessionUser;
    await expect(loadAttachmentForUser(outsider, attachment.id)).rejects.toBeInstanceOf(ForbiddenError);
    const noPerms = (await createUserContext(prisma, { storePermissions: [], storeIds: [storeA] })) as SessionUser;
    await expect(loadAttachmentForUser(noPerms, attachment.id)).rejects.toBeInstanceOf(ForbiddenError);
  });

  it('404s unknown attachment ids', async () => {
    await expect(loadAttachmentForUser(admin, 'att-does-not-exist')).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe('inbound hydration from platform references', () => {
  function stubMediaFetch(lookup: { url: string; mime_type?: string }, bytes: Buffer) {
    const seen: Array<{ url: string; auth?: string }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        const headers = (init?.headers ?? {}) as Record<string, string>;
        seen.push({ url: String(url), auth: headers.authorization });
        if (String(url).includes('graph.facebook.com')) {
          return new Response(JSON.stringify({ url: lookup.url, mime_type: lookup.mime_type ?? 'image/png' }), { status: 200, headers: { 'content-type': 'application/json' } });
        }
        return new Response(new Uint8Array(bytes), { status: 200, headers: { 'content-type': 'image/png' } });
      }),
    );
    return seen;
  }

  async function waitForHydrated(conversationId: string) {
    await vi.waitFor(
      async () => {
        const attachment = await prisma.communicationAttachment.findFirst({ where: { message: { conversationId } }, orderBy: { createdAt: 'desc' } });
        expect(attachment?.storageKey).toBeTruthy();
        return attachment!;
      },
      { timeout: 8000, interval: 50 },
    );
    return prisma.communicationAttachment.findFirstOrThrow({ where: { message: { conversationId } }, orderBy: { createdAt: 'desc' } });
  }

  it('WhatsApp: resolves media id with the account token, downloads, persists, then serves internally', async () => {
    const conversation = await whatsAppConversation('8801555444333');
    const seen = stubMediaFetch({ url: 'https://lookaside.fbsbx.com/media/media-99' }, PNG_BYTES);
    await processSingleEvent(
      whatsAppInbound('8801555444333', 'wamid-media-1', [{ externalAttachmentId: 'media-99', type: 'image', url: null, mimeType: 'image/jpeg', filename: null, sizeBytes: null, metadata: {} }], null),
    );
    const hydrated = await waitForHydrated(conversation.id);
    expect(hydrated.sizeBytes).toBe(PNG_BYTES.length);
    // The token is used server-side only, for THIS account.
    expect(seen[0]?.url).toContain('/media-99');
    expect(seen[0]?.auth).toBe('Bearer wa-system-token-123');
    expect(seen[1]?.url).toBe('https://lookaside.fbsbx.com/media/media-99');
    expect(seen[1]?.auth).toBe('Bearer wa-system-token-123');

    const served = await loadAttachmentForUser(viewerA, hydrated.id);
    expect(served.bytes.equals(PNG_BYTES)).toBe(true);
  });

  it('WhatsApp: an untrusted media URL is never fetched and nothing is persisted', async () => {
    const conversation = await whatsAppConversation('8801666777888');
    const seen = stubMediaFetch({ url: 'https://evil.example/steal.png' }, PNG_BYTES);
    await processSingleEvent(
      whatsAppInbound('8801666777888', 'wamid-media-2', [{ externalAttachmentId: 'media-evil', type: 'image', url: null, mimeType: 'image/jpeg', filename: null, sizeBytes: null, metadata: {} }], null),
    );
    // Background hydration attempted the lookup, refused the URL, and stopped.
    await vi.waitFor(() => expect(seen.length).toBeGreaterThan(0), { timeout: 5000, interval: 50 });
    await new Promise((resolve) => setTimeout(resolve, 250));
    const row = await prisma.communicationAttachment.findFirstOrThrow({ where: { message: { conversationId: conversation.id } }, orderBy: { createdAt: 'desc' } });
    expect(row.storageKey).toBeNull();
    expect(seen.some((s) => s.url.includes('evil.example'))).toBe(false);
  });

  it('Messenger: hydrates from the signed CDN URL without sending the page token', async () => {
    const conversation = await messengerConversation('psid-media');
    const seen = stubMediaFetch({ url: 'https://unused.example/' }, PNG_BYTES);
    await processSingleEvent(
      messengerInbound('psid-media', 'm-media-1', [
        { externalAttachmentId: null, type: 'image', url: 'https://scontent.xx.fbcdn.net/v/photo.jpg', mimeType: 'image/jpeg', filename: null, sizeBytes: null, metadata: {} },
      ]),
    );
    const hydrated = await waitForHydrated(conversation.id);
    expect(hydrated.storageKey).toBeTruthy();
    expect(seen.length).toBeGreaterThanOrEqual(1);
    expect(seen.every((s) => s.auth === undefined)).toBe(true);
  });

  it('hydrateAttachmentsForMessage hydrates a pre-existing media-id-only row (recovery path)', async () => {
    const conversation = await whatsAppConversation('8801888999000');
    stubMediaFetch({ url: 'https://lookaside.fbsbx.com/media/media-3' }, PNG_BYTES);
    await processSingleEvent(
      whatsAppInbound('8801888999000', 'wamid-media-3', [{ externalAttachmentId: 'media-3', type: 'image', url: null, mimeType: 'image/jpeg', filename: null, sizeBytes: null, metadata: {} }], null),
    );
    const attachment = await waitForHydrated(conversation.id);
    // Simulate a legacy row whose binary was never persisted.
    await prisma.communicationAttachment.update({ where: { id: attachment.id }, data: { storageKey: null } });
    await hydrateAttachmentsForMessage(attachment.messageId);
    const hydrated = await prisma.communicationAttachment.findUniqueOrThrow({ where: { id: attachment.id } });
    expect(hydrated.storageKey).toBeTruthy();
  });

  it('webhook-stored WhatsApp media hydrates in the background after commit', async () => {
    const conversation = await whatsAppConversation('8801777888999');
    stubMediaFetch({ url: 'https://lookaside.fbsbx.com/media/media-bg' }, PNG_BYTES);
    await processSingleEvent(
      whatsAppInbound('8801777888999', 'wamid-media-bg', [{ externalAttachmentId: 'media-bg', type: 'image', url: null, mimeType: 'image/jpeg', filename: null, sizeBytes: null, metadata: {} }], null),
    );
    await vi.waitFor(
      async () => {
        const attachment = await prisma.communicationAttachment.findFirst({ where: { message: { conversationId: conversation.id } }, orderBy: { createdAt: 'desc' } });
        expect(attachment?.storageKey).toBeTruthy();
      },
      { timeout: 8000, interval: 50 },
    );
  });
});
