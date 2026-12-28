import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createTestClient } from './setup';
import { createStore, createUserContext, resetDatabase, unique } from '../helpers/factories';
import type { SessionUser } from '@/lib/auth/session';
import { connectMetaAccounts, disconnectMetaAccount } from '@/features/communications/application/commands/meta-accounts';
import { connectWhatsAppAccount, sendWhatsAppTestMessage } from '@/features/communications/application/commands/whatsapp-account';
import { sendConversationMessage, conversationSendState, retryFailedMessage } from '@/features/communications/application/commands/send-message';
import { markConversationRead } from '@/features/communications/application/commands/conversation-read';
import { syncConversationHistory } from '@/features/communications/application/commands/sync-conversation';
import { applyPendingStatusesForMessage, processMetaWebhookEvents, processStatusEvent } from '@/features/communications/application/workflows/process-meta-webhook';
import {
  conversationContext,
  conversationMessages,
  inboxConversations,
} from '@/features/communications/application/queries/conversations';
import { ForbiddenError, ValidationError } from '@/lib/errors';
import type { NormalizedMessageEvent, NormalizedStatusEvent } from '@/features/communications/domain/webhook-normalize';
import { MessagingSendError, type MessagingAdapter, type MessagingAdapterSet } from '@/features/communications/infrastructure/messaging/adapters';
import { nextDocumentNumberStandalone } from '@/lib/documents';
import type { MetaGraphClient } from '@/features/communications/infrastructure/meta-graph';

/*
 * Unified conversations against the real database, with ALL Meta interactions
 * mocked — no network, no real credentials.
 *
 * Covers the outgoing lifecycle (idempotency, echo/send races, failures),
 * platform-authoritative sending (no BMS-side 24h pre-blocking), delivery/read status updates,
 * historical sync with pagination and honest limitations, WhatsApp Cloud API
 * connection, unread/read state, incremental message cursors and store
 * isolation of every query.
 */

let prisma: PrismaClient;
let admin: SessionUser;
let storeA: string;
let storeB: string;

const PAGE_A = 'page-111';
const PAGE_B = 'page-222';
const WA_PHONE_ID = '109876543210987';
const WABA_ID = '1029384756102938';

function mockGraphClient(overrides: Partial<MetaGraphClient> = {}): MetaGraphClient {
  // Subscriptions report the CONFIGURED app id: verification is exact-app
  // only, so the mock must represent this deployment's own app.
  const configuredAppId = () => process.env.META_APP_ID ?? 'mock-meta-app';
  return {
    exchangeCodeForToken: async () => ({ accessToken: 'mock-user-token', expiresIn: 3600 }),
    fetchPageCandidates: async () => ({ candidates: [], truncated: false, pagesWithoutToken: 0 }),
    fetchPageDetails: async ({ pageId }) => ({
      pageId,
      name: 'Mock Page',
      category: null,
      instagramAccountId: null,
      instagramUsername: null,
      businessId: null,
    }),
    debugToken: async () => ({
      isValid: true,
      appId: configuredAppId(),
      type: 'PAGE',
      scopes: ['pages_show_list', 'pages_messaging', 'pages_manage_metadata'],
      expiresAt: null,
      userId: null,
    }),
    subscribePageWebhooks: async () => undefined,
    fetchPageAppSubscriptions: async () => [
      { appId: configuredAppId(), subscribedFields: ['messages', 'message_echoes', 'message_deliveries', 'message_reads'] },
    ],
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

function mockAdapters(overrides: Partial<Record<'MESSENGER' | 'INSTAGRAM' | 'WHATSAPP', Partial<MessagingAdapterSet['MESSENGER']>>> = {}): MessagingAdapterSet {
  const base = (platform: 'MESSENGER' | 'INSTAGRAM' | 'WHATSAPP') => ({
    platform,
    sendText: async () => ({ externalMessageId: `${platform.toLowerCase()}_mid_${Math.random().toString(36).slice(2, 8)}`, status: 'SENT' as const }),
    ...(platform === 'WHATSAPP'
      ? { sendTemplate: async () => ({ externalMessageId: `wamid_${Math.random().toString(36).slice(2, 8)}`, status: 'SENT' as const }) }
      : {}),
    ...(overrides[platform] ?? {}),
  });
  return { MESSENGER: base('MESSENGER'), INSTAGRAM: base('INSTAGRAM'), WHATSAPP: base('WHATSAPP') } as MessagingAdapterSet;
}

async function connectPage(storeId: string, pageId: string) {
  await connectMetaAccounts(
    admin,
    storeId,
    [{ platform: 'MESSENGER', externalAccountId: pageId, displayName: `Page ${pageId}`, facebookPageId: pageId, instagramAccountId: null, accessToken: `token-${pageId}` }],
    { graphClient: mockGraphClient() },
  );
  return prisma.communicationAccount.findFirstOrThrow({ where: { externalAccountId: pageId } });
}

function inboundEvent(pageId: string, psid: string, mid: string, text: string, at = Date.now()): NormalizedMessageEvent {
  return {
    accountExternalId: pageId,
    platform: 'MESSENGER',
    externalMessageId: mid,
    direction: 'INBOUND',
    senderExternalId: psid,
    recipientExternalId: pageId,
    customerExternalId: psid,
    customerDisplayName: null,
    text,
    messageType: 'text',
    sentAt: new Date(at),
    attachments: [],
    replyToExternalMessageId: null,
  };
}

function echoEvent(pageId: string, psid: string, mid: string, text: string): NormalizedMessageEvent {
  return {
    accountExternalId: pageId,
    platform: 'MESSENGER',
    externalMessageId: mid,
    direction: 'OUTBOUND',
    senderExternalId: pageId,
    recipientExternalId: psid,
    customerExternalId: psid,
    customerDisplayName: null,
    text,
    messageType: 'text',
    sentAt: new Date(),
    attachments: [],
    replyToExternalMessageId: null,
  };
}

async function createCustomerRow(name: string) {
  return prisma.customer.create({ data: { code: unique('CUS').toUpperCase().slice(0, 25), name } });
}

async function createOrderRow(storeId: string, customerId: string | null) {
  return prisma.order.create({
    data: {
      // Real order codes from the repository's own generator (ORD-######).
      code: await nextDocumentNumberStandalone('ORDER'),
      storeId,
      orderDate: new Date(),
      customerId,
      customerName: 'Order Customer',
    },
  });
}

async function seedConversation(pageId: string, psid: string, options: { lastInboundAt?: Date } = {}) {
  await connectPageIfMissing(pageId);
  await processMetaWebhookEvents([inboundEvent(pageId, psid, `m-seed-${psid}-${Math.random().toString(36).slice(2, 6)}`, 'Customer writes')]);
  const conversation = await prisma.communicationConversation.findFirstOrThrow({
    where: { identity: { externalUserId: psid }, account: { externalAccountId: pageId } },
  });
  if (options.lastInboundAt) {
    await prisma.communicationConversation.update({ where: { id: conversation.id }, data: { lastInboundAt: options.lastInboundAt } });
  }
  return conversation;
}

async function connectPageIfMissing(pageId: string) {
  const existing = await prisma.communicationAccount.findFirst({ where: { externalAccountId: pageId } });
  if (!existing) await connectPage(pageId === PAGE_B ? storeB : storeA, pageId);
}

async function scopedUser(storeIds: string[], storePermissions: string[]): Promise<SessionUser> {
  return createUserContext(prisma, { storePermissions, storeIds });
}

beforeAll(() => {
  prisma = createTestClient();
  // Exact-app webhook verification needs a configured app id; the mock graph
  // client reports this same id in its subscription read-backs.
  process.env.META_APP_ID = 'test-app-id';
  process.env.META_APP_SECRET = 'test-app-secret';
  process.env.META_WEBHOOK_VERIFY_TOKEN = 'test-verify-token';
});

afterAll(async () => {
  await prisma.$disconnect();
});

beforeEach(async () => {
  await resetDatabase(prisma);
  admin = (await createUserContext(prisma, { isSuperAdmin: true })) as SessionUser;
  storeA = (await createStore(prisma, 'Store A')).id;
  storeB = (await createStore(prisma, 'Store B')).id;
});

describe('sending from the composer', () => {
  it('stores the message as SENT with the platform id, and never sends twice for the same request id', async () => {
    const conversation = await seedConversation(PAGE_A, 'psid-1');
    const adapters = mockAdapters({ MESSENGER: { sendText: async () => ({ externalMessageId: 'm_sent_1', status: 'SENT' as const }) } });

    const first = await sendConversationMessage(admin, { conversationId: conversation.id, requestId: 'req-0001-aaaa', text: 'Hello back' }, { adapters });
    expect(first.duplicate).toBe(false);
    expect(first.message.status).toBe('SENT');
    expect(first.message.externalMessageId).toBe('m_sent_1');

    // Retrying the SAME request id is idempotent — no second platform call, no duplicate row.
    let platformCalls = 0;
    const counting = mockAdapters({ MESSENGER: { sendText: async () => { platformCalls += 1; return { externalMessageId: 'm_x', status: 'SENT' as const }; } } });
    const retry = await sendConversationMessage(admin, { conversationId: conversation.id, requestId: 'req-0001-aaaa', text: 'Hello back' }, { adapters: counting });
    expect(retry.duplicate).toBe(true);
    expect(retry.message.id).toBe(first.message.id);
    expect(platformCalls).toBe(0);
    expect(await prisma.communicationMessage.count({ where: { requestId: 'req-0001-aaaa' } })).toBe(1);
  });

  it('records FAILED with an understandable reason when the platform refuses', async () => {
    const conversation = await seedConversation(PAGE_A, 'psid-2');
    const { MessagingSendError } = await import('@/features/communications/infrastructure/messaging/adapters');
    const adapters = mockAdapters({
      MESSENGER: {
        sendText: async () => {
          throw new MessagingSendError('190', 'Invalid OAuth access token');
        },
      },
    });
    const result = await sendConversationMessage(admin, { conversationId: conversation.id, requestId: 'req-fail-1', text: 'hi' }, { adapters });
    expect(result.message.status).toBe('FAILED');
    expect(result.message.failureMessage).toContain('access token');
  });

  it('does not pre-block on the 24-hour window: free text past 24h still reaches the provider', async () => {
    // BMS must NOT gate sends on the stored lastInboundAt: the platform API is
    // the authority on the messaging window. Outside the window the send is
    // attempted exactly like an in-window one (Meta's own refusal, when it
    // happens, is stored on the FAILED message — covered separately).
    const conversation = await seedConversation(PAGE_A, 'psid-3', { lastInboundAt: new Date(Date.now() - 25 * 3600 * 1000) });
    const state = await conversationSendState(admin, conversation.id);
    expect(state.canSend).toBe(true);
    expect(state.blockedReason).toBeNull();

    let reachedProvider = false;
    const adapters = mockAdapters({
      MESSENGER: {
        sendText: async () => {
          reachedProvider = true;
          return { externalMessageId: 'm_late_1', status: 'SENT' as const };
        },
      },
    });
    const result = await sendConversationMessage(admin, { conversationId: conversation.id, requestId: 'req-window-1', text: 'Still delivered by Meta' }, { adapters });
    expect(reachedProvider).toBe(true);
    expect(result.message.status).toBe('SENT');
  });

  it('stores Meta’s own refusal as FAILED with a normalized reason when the platform rejects a late send', async () => {
    const conversation = await seedConversation(PAGE_A, 'psid-3b', { lastInboundAt: new Date(Date.now() - 30 * 3600 * 1000) });
    const adapters = mockAdapters({
      MESSENGER: {
        sendText: async () => {
          throw new MessagingSendError('10', '(#10) Object ID does not exist, or you do not have permission to access it');
        },
      },
    });
    const result = await sendConversationMessage(admin, { conversationId: conversation.id, requestId: 'req-window-2', text: 'Meta will refuse this' }, { adapters });
    expect(result.message.status).toBe('FAILED');
    expect(result.message.failureMessage).toContain('24-hour');
    const row = await prisma.communicationMessage.findUniqueOrThrow({ where: { id: result.message.id } });
    expect(row.status).toBe('FAILED');
    expect(row.failureMessage).toContain('24-hour');
  });

  it('blocks sends on disconnected accounts', async () => {
    const conversation = await seedConversation(PAGE_A, 'psid-4');
    const account = await prisma.communicationAccount.findFirstOrThrow({ where: { externalAccountId: PAGE_A } });
    await disconnectMetaAccount(admin, account.id);
    await expect(
      sendConversationMessage(admin, { conversationId: conversation.id, requestId: 'req-disc-1', text: 'hi' }, { adapters: mockAdapters() }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
  });
});

describe('webhook echo ↔ send API reconciliation', () => {
  it('merges the echo into the pending row when the echo arrives BEFORE the send API response', async () => {
    const conversation = await seedConversation(PAGE_A, 'psid-5');
    // A composer send is in flight: provisional id, SENDING status.
    await prisma.communicationMessage.create({
      data: {
        conversationId: conversation.id,
        externalMessageId: 'pending:req-race-1',
        direction: 'OUTBOUND',
        status: 'SENDING',
        senderExternalId: PAGE_A,
        recipientExternalId: 'psid-5',
        text: 'Race message',
        sentAt: new Date(),
        requestId: 'req-race-1',
      },
    });
    // The webhook echo wins the race.
    const result = await processMetaWebhookEvents([echoEvent(PAGE_A, 'psid-5', 'm_echo_1', 'Race message')]);
    expect(result.echoesReconciled).toBe(1);
    expect(result.stored).toBe(0); // no duplicate message
    const message = await prisma.communicationMessage.findFirstOrThrow({ where: { conversationId: conversation.id, direction: 'OUTBOUND' } });
    expect(message.externalMessageId).toBe('m_echo_1');
    expect(message.status).toBe('SENT');
    expect(await prisma.communicationMessage.count({ where: { text: 'Race message' } })).toBe(1);
  });

  it('deduplicates the echo when the send API response arrived first', async () => {
    const conversation = await seedConversation(PAGE_A, 'psid-6');
    const adapters = mockAdapters({ MESSENGER: { sendText: async () => ({ externalMessageId: 'm_sent_2', status: 'SENT' as const }) } });
    await sendConversationMessage(admin, { conversationId: conversation.id, requestId: 'req-race-2', text: 'Second race' }, { adapters });
    // Now the echo for the same mid arrives.
    const result = await processMetaWebhookEvents([echoEvent(PAGE_A, 'psid-6', 'm_sent_2', 'Second race')]);
    expect(result.duplicates).toBe(1);
    expect(await prisma.communicationMessage.count({ where: { externalMessageId: 'm_sent_2' } })).toBe(1);
  });
});

describe('delivery and read status updates', () => {
  it('applies delivery mids and the read watermark, and never downgrades a READ message', async () => {
    const conversation = await seedConversation(PAGE_A, 'psid-7');
    const adapters = mockAdapters({ MESSENGER: { sendText: async () => ({ externalMessageId: 'm_st_1', status: 'SENT' as const }) } });
    await sendConversationMessage(admin, { conversationId: conversation.id, requestId: 'req-st-1', text: 'Status me' }, { adapters });

    const delivery: NormalizedStatusEvent = {
      accountExternalId: PAGE_A,
      platform: 'MESSENGER',
      kind: 'DELIVERY',
      externalMessageIds: ['m_st_1'],
      watermark: null,
      failureCode: null,
      failureMessage: null,
    };
    const delivered = await processMetaWebhookEvents([], [delivery]);
    expect(delivered.statusUpdates).toBe(1);
    let message = await prisma.communicationMessage.findFirstOrThrow({ where: { externalMessageId: 'm_st_1' } });
    expect(message.status).toBe('DELIVERED');
    expect(message.deliveredAt).toBeTruthy();

    // Read watermark after the message was sent → READ.
    const read: NormalizedStatusEvent = { ...delivery, kind: 'READ', externalMessageIds: [], watermark: new Date(Date.now() + 60000) };
    await processMetaWebhookEvents([], [read]);
    message = await prisma.communicationMessage.findFirstOrThrow({ where: { externalMessageId: 'm_st_1' } });
    expect(message.status).toBe('READ');
    expect(message.readAt).toBeTruthy();

    // A late duplicate delivery must NOT downgrade READ.
    await processMetaWebhookEvents([], [delivery]);
    message = await prisma.communicationMessage.findFirstOrThrow({ where: { externalMessageId: 'm_st_1' } });
    expect(message.status).toBe('READ');
  });

  it('applies WhatsApp per-message statuses including FAILED with the platform reason', async () => {
    await connectWhatsAppAccount(
      admin,
      storeA,
      { wabaId: WABA_ID, phoneNumberId: WA_PHONE_ID, displayName: 'Store WA', accessToken: 'wa-system-token-123' },
      { graphClient: mockGraphClient() },
    );
    await processMetaWebhookEvents([
      {
        accountExternalId: WA_PHONE_ID,
        platform: 'WHATSAPP',
        externalMessageId: 'wamid.in1',
        direction: 'INBOUND',
        senderExternalId: '8801712345678',
        recipientExternalId: WA_PHONE_ID,
        customerExternalId: '8801712345678',
        customerDisplayName: 'Karim',
        text: 'Hello from WhatsApp',
        messageType: 'text',
        sentAt: new Date(),
        attachments: [],
        replyToExternalMessageId: null,
      },
    ]);
    const identity = await prisma.communicationIdentity.findFirstOrThrow({ where: { externalUserId: '8801712345678' } });
    expect(identity.displayName).toBe('Karim'); // profile name captured

    const conversation = await prisma.communicationConversation.findFirstOrThrow({ where: { identityId: identity.id } });
    const adapters = mockAdapters({ WHATSAPP: { sendText: async () => ({ externalMessageId: 'wamid.out1', status: 'SENT' as const }) } });
    await sendConversationMessage(admin, { conversationId: conversation.id, requestId: 'req-wa-1', text: 'WA reply' }, { adapters });

    const failed: NormalizedStatusEvent = {
      accountExternalId: WA_PHONE_ID,
      platform: 'WHATSAPP',
      kind: 'FAILED',
      externalMessageIds: ['wamid.out1'],
      watermark: null,
      failureCode: '131047',
      failureMessage: 'Re-engagement message: more than 24 hours have passed',
    };
    await processMetaWebhookEvents([], [failed]);
    const message = await prisma.communicationMessage.findFirstOrThrow({ where: { externalMessageId: 'wamid.out1' } });
    expect(message.status).toBe('FAILED');
    expect(message.failureCode).toBe('131047');
    expect(message.failureMessage).toContain('24 hours');
  });

  it('attempts WhatsApp free text past the 24h service window instead of forcing a template', async () => {
    await connectWhatsAppAccount(
      admin,
      storeA,
      { wabaId: WABA_ID, phoneNumberId: WA_PHONE_ID, displayName: 'Store WA', accessToken: 'wa-system-token-123' },
      { graphClient: mockGraphClient() },
    );
    await processMetaWebhookEvents([
      {
        accountExternalId: WA_PHONE_ID,
        platform: 'WHATSAPP',
        externalMessageId: 'wamid.in2',
        direction: 'INBOUND',
        senderExternalId: '8801812345678',
        recipientExternalId: WA_PHONE_ID,
        customerExternalId: '8801812345678',
        customerDisplayName: null,
        text: 'Old message',
        messageType: 'text',
        sentAt: new Date(),
        attachments: [],
        replyToExternalMessageId: null,
      },
    ]);
    const conversation = await prisma.communicationConversation.findFirstOrThrow({ where: { identity: { externalUserId: '8801812345678' } } });
    await prisma.communicationConversation.update({ where: { id: conversation.id }, data: { lastInboundAt: new Date(Date.now() - 30 * 3600 * 1000) } });

    // Free text outside the window is ATTEMPTED (the platform decides), and
    // the send state no longer reports any template requirement.
    const state = await conversationSendState(admin, conversation.id);
    expect(state.canSend).toBe(true);
    expect(state.blockedReason).toBeNull();
    let freeTextReachedProvider = false;
    const freeTextAdapters = mockAdapters({
      WHATSAPP: {
        sendText: async () => {
          freeTextReachedProvider = true;
          return { externalMessageId: 'wamid.late1', status: 'SENT' as const };
        },
      },
    });
    const freeTextResult = await sendConversationMessage(
      admin,
      { conversationId: conversation.id, requestId: 'req-wa-2', text: 'Free text past the window' },
      { adapters: freeTextAdapters },
    );
    expect(freeTextReachedProvider).toBe(true);
    expect(freeTextResult.message.status).toBe('SENT');

    // An approved template also goes through (explicit choice, as before).
    let templateSent = false;
    const adapters = mockAdapters({
      WHATSAPP: {
        sendTemplate: async () => {
          templateSent = true;
          return { externalMessageId: 'wamid.tpl9', status: 'SENT' as const };
        },
      } as never,
    });
    const result = await sendConversationMessage(
      admin,
      { conversationId: conversation.id, requestId: 'req-wa-3', template: { name: 'order_update', language: 'en' } },
      { adapters },
    );
    expect(templateSent).toBe(true);
    expect(result.message.status).toBe('SENT');
  });
});

describe('WhatsApp Cloud API connection', () => {
  it('verifies credentials before storing, keeps them encrypted, and refuses cross-store takeovers', async () => {
    const result = await connectWhatsAppAccount(
      admin,
      storeA,
      { wabaId: WABA_ID, phoneNumberId: WA_PHONE_ID, displayName: 'Store WA', accessToken: 'wa-system-token-123' },
      { graphClient: mockGraphClient() },
    );
    expect(result.webhookStatus).toBe('ok');
    expect(result.webhookLastError).toBeNull();
    const account = await prisma.communicationAccount.findUniqueOrThrow({ where: { id: result.accountId } });
    expect(account.platform).toBe('WHATSAPP');
    expect(account.wabaId).toBe(WABA_ID);
    expect(account.phoneNumberId).toBe(WA_PHONE_ID);
    expect(account.externalAccountId).toBe(WA_PHONE_ID); // webhook resolution key
    expect(account.encryptedAccessToken).toMatch(/^bms-courier:v1:/); // encrypted, never plaintext
    expect(account.encryptedAccessToken).not.toContain('wa-system-token-123');

    // Invalid credentials are refused before anything is stored.
    const refusing = mockGraphClient({
      verifyWhatsAppNumber: async () => {
        throw new Error('Invalid OAuth access token');
      },
    });
    await expect(
      connectWhatsAppAccount(admin, storeB, { wabaId: WABA_ID, phoneNumberId: '999888777666555', displayName: 'Bad', accessToken: 'bad-token-x' }, { graphClient: refusing }),
    ).rejects.toMatchObject({ code: 'VALIDATION' });
    expect(await prisma.communicationAccount.count({ where: { externalAccountId: '999888777666555' } })).toBe(0);

    // The same phone number in another store is a conflict while connected.
    await expect(
      connectWhatsAppAccount(admin, storeB, { wabaId: WABA_ID, phoneNumberId: WA_PHONE_ID, displayName: 'Thief', accessToken: 'other-token-1' }, { graphClient: mockGraphClient() }),
    ).rejects.toMatchObject({ code: 'CONFLICT' });
  });
});

describe('WhatsApp explicit test-template send', () => {
  async function connectWhatsApp() {
    const result = await connectWhatsAppAccount(
      admin,
      storeA,
      { wabaId: WABA_ID, phoneNumberId: WA_PHONE_ID, displayName: 'Store WA', accessToken: 'wa-system-token-123' },
      { graphClient: mockGraphClient() },
    );
    return result.accountId;
  }

  it('sends an approved template through the Cloud API adapter and reports Meta acceptance honestly (not delivery)', async () => {
    const accountId = await connectWhatsApp();
    let captured: Parameters<NonNullable<MessagingAdapter['sendTemplate']>>[0] | null = null;
    const adapter: MessagingAdapter = {
      platform: 'WHATSAPP',
      sendText: async () => {
        throw new Error('test send must never use free text');
      },
      sendTemplate: async (params) => {
        captured = params;
        return { externalMessageId: 'wamid.accepted1', status: 'SENT' as const };
      },
    };
    const result = await sendWhatsAppTestMessage(
      admin,
      { accountId, recipientPhone: '+880 1700-000000', templateName: 'order_update', templateLanguage: 'en' },
      { whatsappAdapter: adapter },
    );
    expect(result.messageId).toBe('wamid.accepted1');
    expect(result.detail).toContain('NOT proof of delivery');
    // Endpoint identity = the phone number id; recipient normalized to wa_id digits.
    expect(captured).toMatchObject({
      accountExternalId: WA_PHONE_ID,
      recipientExternalId: '8801700000000',
      templateName: 'order_update',
      templateLanguage: 'en',
    });
    // The stored token was decrypted for the call but is never in the result.
    expect(captured!.accessToken).toBe('wa-system-token-123');
    expect(JSON.stringify(result)).not.toContain('wa-system-token-123');
  });

  it('surfaces Meta template refusals safely (code + message, never the token)', async () => {
    const accountId = await connectWhatsApp();
    const adapter: MessagingAdapter = {
      platform: 'WHATSAPP',
      sendText: async () => {
        throw new Error('unused');
      },
      sendTemplate: async () => {
        throw new MessagingSendError('132000', '(#132000) Template not found');
      },
    };
    await expect(
      sendWhatsAppTestMessage(
        admin,
        { accountId, recipientPhone: '8801700000000', templateName: 'not_approved', templateLanguage: 'en' },
        { whatsappAdapter: adapter },
      ),
    ).rejects.toThrow(/Template not found/);
    await expect(
      sendWhatsAppTestMessage(
        admin,
        { accountId, recipientPhone: '8801700000000', templateName: 'not_approved', templateLanguage: 'en' },
        { whatsappAdapter: adapter },
      ),
    ).rejects.toThrowError(ValidationError);
  });

  it('refuses non-WhatsApp accounts, disconnected accounts, bad recipients and unauthorized users', async () => {
    const conversation = await seedConversation(PAGE_A, 'psid-1');
    const messengerAccount = await prisma.communicationConversation.findUniqueOrThrow({
      where: { id: conversation.id },
      select: { accountId: true },
    });
    await expect(
      sendWhatsAppTestMessage(admin, { accountId: messengerAccount.accountId, recipientPhone: '8801700000000', templateName: 'x', templateLanguage: 'en' }),
    ).rejects.toThrow(/only applies to connected WhatsApp/);

    const accountId = await connectWhatsApp();
    await expect(
      sendWhatsAppTestMessage(admin, { accountId, recipientPhone: '123', templateName: 'order_update', templateLanguage: 'en' }),
    ).rejects.toThrow(/country code/);

    const outsider = (await createUserContext(prisma, { storePermissions: [], storeIds: [storeA] })) as SessionUser;
    await expect(
      sendWhatsAppTestMessage(outsider, { accountId, recipientPhone: '8801700000000', templateName: 'order_update', templateLanguage: 'en' }),
    ).rejects.toThrowError(ForbiddenError);

    await disconnectMetaAccount(admin, accountId);
    await expect(
      sendWhatsAppTestMessage(admin, { accountId, recipientPhone: '8801700000000', templateName: 'order_update', templateLanguage: 'en' }),
    ).rejects.toThrow(/disconnected/);
  });
});

describe('historical synchronization', () => {
  it('imports a page of Messenger history with dedupe and an older-messages cursor', async () => {
    const conversation = await seedConversation(PAGE_A, 'psid-8');
    const graph = mockGraphClient({
      fetchConversationMessages: async () => ({
        messages: [
          { id: 'm_hist_1', createdAt: new Date(Date.now() - 3600 * 1000), senderExternalId: 'psid-8', recipientExternalId: PAGE_A, text: 'Old question', attachments: [] },
          { id: 'm_hist_2', createdAt: new Date(Date.now() - 3500 * 1000), senderExternalId: PAGE_A, recipientExternalId: 'psid-8', text: 'Old answer', attachments: [] },
        ],
        beforeCursor: 'cursor-older-1',
        afterCursor: null,
      }),
    });
    const first = await syncConversationHistory(admin, conversation.id, { graphClient: graph });
    expect(first.supported).toBe(true);
    expect(first.imported).toBe(2);
    expect(first.hasOlder).toBe(true);
    const stored = await prisma.communicationMessage.findMany({ where: { conversationId: conversation.id, externalMessageId: { in: ['m_hist_1', 'm_hist_2'] } } });
    expect(stored.map((message) => message.direction).sort()).toEqual(['INBOUND', 'OUTBOUND']);
    expect((await prisma.communicationConversation.findUniqueOrThrow({ where: { id: conversation.id } })).syncCursor).toBe('cursor-older-1');

    // Syncing the same page again imports nothing (dedupe on message id).
    const again = await syncConversationHistory(admin, conversation.id, { graphClient: graph });
    expect(again.imported).toBe(0);
    expect(again.skipped).toBe(2);
  });

  it('reports WhatsApp history as unavailable instead of pretending', async () => {
    await connectWhatsAppAccount(
      admin,
      storeA,
      { wabaId: WABA_ID, phoneNumberId: WA_PHONE_ID, displayName: 'Store WA', accessToken: 'wa-system-token-123' },
      { graphClient: mockGraphClient() },
    );
    await processMetaWebhookEvents([
      {
        accountExternalId: WA_PHONE_ID,
        platform: 'WHATSAPP',
        externalMessageId: 'wamid.in9',
        direction: 'INBOUND',
        senderExternalId: '8801912345678',
        recipientExternalId: WA_PHONE_ID,
        customerExternalId: '8801912345678',
        customerDisplayName: null,
        text: 'Hi',
        messageType: 'text',
        sentAt: new Date(),
        attachments: [],
        replyToExternalMessageId: null,
      },
    ]);
    const conversation = await prisma.communicationConversation.findFirstOrThrow({ where: { identity: { externalUserId: '8801912345678' } } });
    const result = await syncConversationHistory(admin, conversation.id, { graphClient: mockGraphClient() });
    expect(result.supported).toBe(false);
    expect(result.note).toContain('does not provide chat history');
  });
});

describe('inbox, unread state and store isolation', () => {
  it('lists conversations across permitted stores only, computes unread per user and clears it on read', async () => {
    const conversationA = await seedConversation(PAGE_A, 'psid-10');
    const conversationB = await seedConversation(PAGE_B, 'psid-11');

    const viewerA = await scopedUser([storeA], ['communications.history.view']);
    const inbox = await inboxConversations(viewerA, {});
    expect(inbox.items).toHaveLength(1);
    expect(inbox.items[0]!.id).toBe(conversationA.id);
    expect(inbox.items[0]!.unreadCount).toBe(1);
    expect(inbox.stores.map((store) => store.id)).toEqual([storeA]);

    // Store B's conversation is invisible and its id is unusable.
    await expect(conversationContext(viewerA, conversationB.id)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(conversationMessages(viewerA, conversationB.id, {})).rejects.toMatchObject({ code: 'NOT_FOUND' });

    // Reading clears the unread count for THIS user only.
    await markConversationRead(viewerA, conversationA.id);
    const afterRead = await inboxConversations(viewerA, {});
    expect(afterRead.items[0]!.unreadCount).toBe(0);
    const adminInbox = await inboxConversations(admin, {});
    expect(adminInbox.items.find((item) => item.id === conversationA.id)?.unreadCount).toBe(1);

    // The unread-only filter hides the read conversation for the viewer.
    const unreadOnly = await inboxConversations(viewerA, { unreadOnly: true });
    expect(unreadOnly.items).toHaveLength(0);
  });

  it('returns only changed messages for the incremental since cursor', async () => {
    const conversation = await seedConversation(PAGE_A, 'psid-12');
    const initial = await conversationMessages(admin, conversation.id, {});
    expect(initial.messages).toHaveLength(1);

    const since = initial.serverTime;
    // Nothing changed yet.
    const quiet = await conversationMessages(admin, conversation.id, { since });
    expect(quiet.messages).toHaveLength(0);

    // A new inbound message and a status change both appear after the cursor.
    await new Promise((resolve) => setTimeout(resolve, 5));
    await processMetaWebhookEvents([inboundEvent(PAGE_A, 'psid-12', 'm-new-1', 'Fresh message')]);
    const changed = await conversationMessages(admin, conversation.id, { since });
    expect(changed.messages).toHaveLength(1);
    expect(changed.messages[0]!.text).toBe('Fresh message');
  });

  it('separates viewing from sending: history-viewers without communications.send cannot reply', async () => {
    const conversation = await seedConversation(PAGE_A, 'psid-13');
    const viewerA = await scopedUser([storeA], ['communications.history.view']);
    // Reading works…
    const context = await conversationContext(viewerA, conversation.id);
    expect(context.id).toBe(conversation.id);
    const state = await conversationSendState(viewerA, conversation.id);
    expect(state.canSend).toBe(false);
    expect(state.blockedReason).toContain('permission to reply');
    // …sending does not.
    await expect(
      sendConversationMessage(viewerA, { conversationId: conversation.id, requestId: 'req-perm-1', text: 'nope' }, { adapters: mockAdapters() }),
    ).rejects.toBeInstanceOf(ForbiddenError);

    // A sender in store B cannot send into store A's conversation either.
    const senderB = await scopedUser([storeB], ['communications.history.view', 'communications.send']);
    await expect(
      sendConversationMessage(senderB, { conversationId: conversation.id, requestId: 'req-perm-2', text: 'nope' }, { adapters: mockAdapters() }),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });
});

describe('send retry semantics (duplicate vs retry vs ambiguous)', () => {
  it('resubmitting the same request id after a definitive failure returns the failed row without resending', async () => {
    const conversation = await seedConversation(PAGE_A, 'psid-retry-1');
    const { MessagingSendError } = await import('@/features/communications/infrastructure/messaging/adapters');
    let calls = 0;
    const failing = mockAdapters({
      MESSENGER: {
        sendText: async () => {
          calls += 1;
          throw new MessagingSendError('190', 'Invalid OAuth access token');
        },
      },
    });
    const first = await sendConversationMessage(admin, { conversationId: conversation.id, requestId: 'req-retry-dup', text: 'please retry me' }, { adapters: failing });
    expect(first.message.status).toBe('FAILED');
    const again = await sendConversationMessage(admin, { conversationId: conversation.id, requestId: 'req-retry-dup', text: 'please retry me' }, { adapters: failing });
    expect(again.duplicate).toBe(true);
    expect(again.message.id).toBe(first.message.id);
    expect(calls).toBe(1);
  });

  it('retries a definitive failure as a NEW linked attempt with a fresh idempotency key', async () => {
    const conversation = await seedConversation(PAGE_A, 'psid-retry-2');
    const { MessagingSendError } = await import('@/features/communications/infrastructure/messaging/adapters');
    const failing = mockAdapters({
      MESSENGER: {
        sendText: async () => {
          throw new MessagingSendError('10', 'Permission denied');
        },
      },
    });
    const first = await sendConversationMessage(admin, { conversationId: conversation.id, requestId: 'req-retry-def-1', text: 'retry this text' }, { adapters: failing });
    expect(first.message.status).toBe('FAILED');

    let platformCalls = 0;
    const succeeding = mockAdapters({
      MESSENGER: {
        sendText: async () => {
          platformCalls += 1;
          return { externalMessageId: 'm_retried_1', status: 'SENT' as const };
        },
      },
    });
    const retried = await retryFailedMessage(admin, first.message.id, { adapters: succeeding });
    expect(retried.duplicate).toBe(false);
    expect(retried.message.status).toBe('SENT');
    expect(platformCalls).toBe(1);

    const newRow = await prisma.communicationMessage.findUniqueOrThrow({ where: { id: retried.message.id } });
    expect(newRow.retriedFromMessageId).toBe(first.message.id);
    expect(newRow.requestId).not.toBe('req-retry-def-1');
    expect(newRow.text).toBe('retry this text');
    // The failed attempt remains as the audit trail.
    const original = await prisma.communicationMessage.findUniqueOrThrow({ where: { id: first.message.id } });
    expect(original.status).toBe('FAILED');
  });

  it('marks transport-ambiguous outcomes OUTCOME_UNKNOWN and refuses to blindly resend', async () => {
    const conversation = await seedConversation(PAGE_A, 'psid-retry-3');
    let calls = 0;
    const flaky = mockAdapters({
      MESSENGER: {
        sendText: async () => {
          calls += 1;
          throw new Error('ECONNRESET');
        },
      },
    });
    const first = await sendConversationMessage(admin, { conversationId: conversation.id, requestId: 'req-retry-amb-1', text: 'did this arrive?' }, { adapters: flaky });
    expect(first.message.status).toBe('FAILED');
    expect(first.message.failureCode).toBe('OUTCOME_UNKNOWN');

    const attempt = await retryFailedMessage(admin, first.message.id, { adapters: flaky });
    expect(attempt.needsConfirmation).toBe(true);
    expect(attempt.message.id).toBe(first.message.id);
    expect(calls).toBe(1); // never blindly resent
  });

  it('adopts the delivered echo for an ambiguous outcome instead of resending', async () => {
    const conversation = await seedConversation(PAGE_A, 'psid-retry-4');
    const flaky = mockAdapters({
      MESSENGER: {
        sendText: async () => {
          throw new Error('socket timeout');
        },
      },
    });
    const first = await sendConversationMessage(admin, { conversationId: conversation.id, requestId: 'req-retry-amb-2', text: 'echo will prove it' }, { adapters: flaky });
    expect(first.message.failureCode).toBe('OUTCOME_UNKNOWN');

    // The echo of the actually-delivered message exists (no request id tie).
    const echo = await prisma.communicationMessage.create({
      data: {
        conversationId: conversation.id,
        externalMessageId: 'm_echo_real_1',
        direction: 'OUTBOUND',
        status: 'SENT',
        senderExternalId: PAGE_A,
        recipientExternalId: 'psid-retry-4',
        text: 'echo will prove it',
        sentAt: new Date(),
      },
    });

    let calls = 0;
    const succeeding = mockAdapters({
      MESSENGER: {
        sendText: async () => {
          calls += 1;
          return { externalMessageId: 'm_should_not_send', status: 'SENT' as const };
        },
      },
    });
    const retried = await retryFailedMessage(admin, first.message.id, { adapters: succeeding });
    expect(retried.duplicate).toBe(true);
    expect(retried.message.id).toBe(echo.id);
    expect(calls).toBe(0); // reconciled, not resent
    expect(await prisma.communicationMessage.findUnique({ where: { id: first.message.id } })).toBeNull();
    const adopted = await prisma.communicationMessage.findUniqueOrThrow({ where: { id: echo.id } });
    expect(adopted.requestId).toBe('req-retry-amb-2');
  });

  it('retries a failed WhatsApp template as a structured template with stored name/language', async () => {
    const { accountId } = await connectWhatsAppAccount(
      admin,
      storeA,
      { wabaId: WABA_ID, phoneNumberId: WA_PHONE_ID, displayName: 'Store WA', accessToken: 'wa-system-token-123' },
      { graphClient: mockGraphClient() },
    );
    const identity = await prisma.communicationIdentity.create({
      data: { accountId, externalUserId: '8801712345678', displayName: 'Karim' },
    });
    const conversation = await prisma.communicationConversation.create({
      data: { accountId, identityId: identity.id, externalConversationId: 'waba-conv-1', lastInboundAt: new Date() },
    });

    const { MessagingSendError } = await import('@/features/communications/infrastructure/messaging/adapters');
    const failing = mockAdapters({
      WHATSAPP: {
        sendTemplate: async () => {
          throw new MessagingSendError('131047', 'Re-engagement message is blocked');
        },
      },
    });
    const first = await sendConversationMessage(
      admin,
      { conversationId: conversation.id, requestId: 'req-tpl-1', template: { name: 'order_update', language: 'en_US' } },
      { adapters: failing },
    );
    expect(first.message.status).toBe('FAILED');
    const failedRow = await prisma.communicationMessage.findUniqueOrThrow({ where: { id: first.message.id } });
    expect(failedRow.templateName).toBe('order_update');
    expect(failedRow.templateLanguageCode).toBe('en_US');
    expect(failedRow.messageType).toBe('template');

    const seen: Array<Record<string, unknown>> = [];
    let textCalls = 0;
    const succeeding = mockAdapters({
      WHATSAPP: {
        sendTemplate: async (params: { templateName: string; templateLanguage: string }) => {
          seen.push(params as unknown as Record<string, unknown>);
          return { externalMessageId: 'wamid_tpl_1', status: 'SENT' as const };
        },
        sendText: async () => {
          textCalls += 1;
          return { externalMessageId: 'wamid_should_not', status: 'SENT' as const };
        },
      },
    });
    const retried = await retryFailedMessage(admin, first.message.id, { adapters: succeeding });
    expect(retried.message.status).toBe('SENT');
    expect(textCalls).toBe(0); // never downgraded to free text
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ templateName: 'order_update', templateLanguage: 'en_US' });
  });
});

describe('early status parking (out-of-order receipts)', () => {
  it('parks a delivery status that arrives before the send response, then applies it monotonically', async () => {
    const conversation = await seedConversation(PAGE_A, 'psid-park-1');
    const early: NormalizedStatusEvent = {
      accountExternalId: PAGE_A,
      platform: 'MESSENGER',
      kind: 'DELIVERY',
      externalMessageIds: ['m_early_1'],
      watermark: null,
      failureCode: null,
      failureMessage: null,
    };
    const updated = await processStatusEvent(early);
    expect(updated).toBe(0); // parked, not dropped
    const parked = await prisma.communicationPendingStatus.findFirstOrThrow({ where: { externalMessageId: 'm_early_1' } });
    expect(parked.kind).toBe('DELIVERED');

    const adapters = mockAdapters({ MESSENGER: { sendText: async () => ({ externalMessageId: 'm_early_1', status: 'SENT' as const }) } });
    const sent = await sendConversationMessage(admin, { conversationId: conversation.id, requestId: 'req-park-1', text: 'early status me' }, { adapters });
    expect(sent.message.status).toBe('DELIVERED');
    expect(await prisma.communicationPendingStatus.count({ where: { externalMessageId: 'm_early_1' } })).toBe(0);

    // A late-parked DELIVERY must never downgrade a READ message.
    const message = await prisma.communicationMessage.findUniqueOrThrow({ where: { id: sent.message.id } });
    await prisma.communicationMessage.update({ where: { id: message.id }, data: { status: 'READ', readAt: new Date() } });
    await processStatusEvent(early);
    const account = await prisma.communicationAccount.findFirstOrThrow({ where: { externalAccountId: PAGE_A } });
    await applyPendingStatusesForMessage(prisma, { accountId: account.id, externalMessageId: 'm_early_1', messageId: message.id });
    const after = await prisma.communicationMessage.findUniqueOrThrow({ where: { id: message.id } });
    expect(after.status).toBe('READ');
  });
});

describe('WhatsApp WABA membership proof', () => {
  it('refuses to store a phone number that does not belong to the supplied WABA', async () => {
    const foreign = mockGraphClient({
      fetchWhatsAppPhoneNumbers: async () => ({
        numbers: [{ id: 'someone-elses-number', displayPhoneNumber: '+8801999', verifiedName: 'Other Shop' }],
        truncated: false,
      }),
    });
    await expect(
      connectWhatsAppAccount(
        admin,
        storeB,
        { wabaId: WABA_ID, phoneNumberId: WA_PHONE_ID, displayName: 'Store WA B', accessToken: 'wa-system-token-xyz' },
        { graphClient: foreign },
      ),
    ).rejects.toThrow(/does not belong/);
    const stored = await prisma.communicationAccount.findFirst({ where: { phoneNumberId: WA_PHONE_ID, storeId: storeB } });
    expect(stored).toBeNull();
  });
});

describe('ordercode: references sent from the composer', () => {
  it('matches a successfully sent reference without requiring a platform echo', async () => {
    const conversation = await seedConversation(PAGE_A, 'psid-oc-1');
    const customer = await createCustomerRow('Composer Customer');
    const order = await createOrderRow(storeA, customer.id);
    const text = `ordercode:${order.code} Your parcel ships tomorrow`;

    const adapters = mockAdapters({ MESSENGER: { sendText: async () => ({ externalMessageId: 'm_oc_1', status: 'SENT' as const }) } });
    const result = await sendConversationMessage(admin, { conversationId: conversation.id, requestId: 'req-oc-1', text }, { adapters });
    expect(result.message.status).toBe('SENT');

    // No echo has been delivered — the composer send itself matched.
    const message = await prisma.communicationMessage.findUniqueOrThrow({ where: { id: result.message.id } });
    expect(message).toMatchObject({ orderReference: order.code, isSystemReference: true, orderId: order.id });
    const identity = await prisma.communicationIdentity.findFirstOrThrow({ where: { externalUserId: 'psid-oc-1' } });
    expect(identity.customerId).toBe(customer.id);
    const conv = await prisma.communicationConversation.findUniqueOrThrow({ where: { id: conversation.id } });
    expect(conv.orderId).toBe(order.id);
  });

  it('does not duplicate side effects when the echo arrives after the composer already matched', async () => {
    const conversation = await seedConversation(PAGE_A, 'psid-oc-2');
    const customer = await createCustomerRow('Echo After Composer');
    const order = await createOrderRow(storeA, customer.id);
    const text = `ordercode:${order.code}`;

    const adapters = mockAdapters({ MESSENGER: { sendText: async () => ({ externalMessageId: 'm_oc_2', status: 'SENT' as const }) } });
    await sendConversationMessage(admin, { conversationId: conversation.id, requestId: 'req-oc-2', text }, { adapters });

    // The platform echo arrives afterwards (delivered twice).
    await processMetaWebhookEvents([echoEvent(PAGE_A, 'psid-oc-2', 'm_oc_2', text)]);
    await processMetaWebhookEvents([echoEvent(PAGE_A, 'psid-oc-2', 'm_oc_2', text)]);

    expect(await prisma.communicationMessage.count({ where: { conversationId: conversation.id, externalMessageId: 'm_oc_2' } })).toBe(1);
    const message = await prisma.communicationMessage.findFirstOrThrow({ where: { externalMessageId: 'm_oc_2' } });
    expect(message.orderId).toBe(order.id);
    const identity = await prisma.communicationIdentity.findFirstOrThrow({ where: { externalUserId: 'psid-oc-2' } });
    expect(identity.customerId).toBe(customer.id);
    const metadata = (identity.metadata ?? {}) as { linkConflicts?: unknown[] };
    expect(metadata.linkConflicts ?? []).toHaveLength(0); // no duplicate side effects
  });

  it('does not link an order when the send definitively fails, but links it when the retry succeeds', async () => {
    const conversation = await seedConversation(PAGE_A, 'psid-oc-3');
    const customer = await createCustomerRow('Retry Customer');
    const order = await createOrderRow(storeA, customer.id);
    const text = `ordercode:${order.code}`;

    const refusing = mockAdapters({
      MESSENGER: {
        sendText: async () => {
          throw new MessagingSendError('190', 'Access token expired');
        },
      },
    });
    const failed = await sendConversationMessage(admin, { conversationId: conversation.id, requestId: 'req-oc-3', text }, { adapters: refusing });
    expect(failed.message.status).toBe('FAILED');

    const failedRow = await prisma.communicationMessage.findUniqueOrThrow({ where: { id: failed.message.id } });
    expect(failedRow.orderId).toBeNull();
    expect(failedRow).toMatchObject({ orderReference: order.code, isSystemReference: true });
    let conv = await prisma.communicationConversation.findUniqueOrThrow({ where: { id: conversation.id } });
    expect(conv.orderId).toBeNull();
    let identity = await prisma.communicationIdentity.findFirstOrThrow({ where: { externalUserId: 'psid-oc-3' } });
    expect(identity.customerId).toBeNull();

    // Retry with a working platform: the new attempt links everything.
    const succeeding = mockAdapters({ MESSENGER: { sendText: async () => ({ externalMessageId: 'm_oc_3', status: 'SENT' as const }) } });
    const retried = await retryFailedMessage(admin, failed.message.id, { adapters: succeeding });
    expect(retried.message.status).toBe('SENT');

    const retriedRow = await prisma.communicationMessage.findUniqueOrThrow({ where: { id: retried.message.id } });
    expect(retriedRow.orderId).toBe(order.id);
    conv = await prisma.communicationConversation.findUniqueOrThrow({ where: { id: conversation.id } });
    expect(conv.orderId).toBe(order.id);
    identity = await prisma.communicationIdentity.findFirstOrThrow({ where: { externalUserId: 'psid-oc-3' } });
    expect(identity.customerId).toBe(customer.id);
  });

  it('does not match a foreign-store code sent from the composer', async () => {
    const conversation = await seedConversation(PAGE_A, 'psid-oc-4');
    const foreignCustomer = await createCustomerRow('Foreign Composer Customer');
    const foreignOrder = await createOrderRow(storeB, foreignCustomer.id);

    const adapters = mockAdapters({ MESSENGER: { sendText: async () => ({ externalMessageId: 'm_oc_4', status: 'SENT' as const }) } });
    const result = await sendConversationMessage(
      admin,
      { conversationId: conversation.id, requestId: 'req-oc-4', text: `ordercode:${foreignOrder.code}` },
      { adapters },
    );
    expect(result.message.status).toBe('SENT');
    const message = await prisma.communicationMessage.findUniqueOrThrow({ where: { id: result.message.id } });
    expect(message.orderId).toBeNull();
    const identity = await prisma.communicationIdentity.findFirstOrThrow({ where: { externalUserId: 'psid-oc-4' } });
    expect(identity.customerId).toBeNull();
  });

  it('leaves WhatsApp composer sends unchanged (no echo flow exists to match)', async () => {
    await connectWhatsAppAccount(
      admin,
      storeA,
      { wabaId: WABA_ID, phoneNumberId: WA_PHONE_ID, displayName: 'Store WA', accessToken: 'wa-system-token-123' },
      { graphClient: mockGraphClient() },
    );
    await processMetaWebhookEvents([
      {
        accountExternalId: WA_PHONE_ID,
        platform: 'WHATSAPP',
        externalMessageId: 'wamid.oc-in',
        direction: 'INBOUND',
        senderExternalId: '8801712345678',
        recipientExternalId: WA_PHONE_ID,
        customerExternalId: '8801712345678',
        customerDisplayName: 'Karim',
        text: 'Hello from WhatsApp',
        messageType: 'text',
        sentAt: new Date(),
        attachments: [],
        replyToExternalMessageId: null,
      },
    ]);
    const conversation = await prisma.communicationConversation.findFirstOrThrow({
      where: { identity: { externalUserId: '8801712345678' } },
    });
    const customer = await createCustomerRow('WhatsApp Customer');
    const order = await createOrderRow(storeA, customer.id);

    const adapters = mockAdapters({ WHATSAPP: { sendText: async () => ({ externalMessageId: 'wamid.oc-1', status: 'SENT' as const }) } });
    const result = await sendConversationMessage(
      admin,
      { conversationId: conversation.id, requestId: 'req-oc-wa', text: `ordercode:${order.code}` },
      { adapters },
    );
    expect(result.message.status).toBe('SENT');
    const message = await prisma.communicationMessage.findUniqueOrThrow({ where: { id: result.message.id } });
    expect(message.orderId).toBeNull();
    expect(message.isSystemReference).toBe(false);
    expect(message.orderReference).toBeNull();
  });
});

describe('reply-to-message end to end', () => {
  /** Adapters that record the exact params of every sendText call. */
  function capturingAdapters(captured: Array<Record<string, unknown>>) {
    const make = (platform: 'MESSENGER' | 'INSTAGRAM' | 'WHATSAPP') => ({
      platform,
      sendText: async (params: Record<string, unknown>) => {
        captured.push({ platform, ...params });
        return { externalMessageId: `${platform.toLowerCase()}_reply_${Math.random().toString(36).slice(2, 8)}`, status: 'SENT' as const };
      },
      sendTemplate: async () => ({ externalMessageId: 'wamid.tpl-reply', status: 'SENT' as const }),
    });
    return {
      MESSENGER: make('MESSENGER'),
      INSTAGRAM: make('INSTAGRAM'),
      WHATSAPP: make('WHATSAPP'),
    } as unknown as MessagingAdapterSet;
  }

  async function latestInbound(conversationId: string) {
    return prisma.communicationMessage.findFirstOrThrow({
      where: { conversationId, direction: 'INBOUND' },
      orderBy: { createdAt: 'desc' },
    });
  }

  it('Messenger: a staff reply resolves the original server-side and persists the snapshot', async () => {
    const conversation = await seedConversation(PAGE_A, 'psid-reply-1');
    const original = await latestInbound(conversation.id);
    const captured: Array<Record<string, unknown>> = [];
    const result = await sendConversationMessage(
      admin,
      { conversationId: conversation.id, requestId: 'req-reply-msgr-1', text: 'Answering you directly', replyToMessageId: original.id },
      { adapters: capturingAdapters(captured) },
    );
    expect(result.message.status).toBe('SENT');
    expect(captured).toHaveLength(1);
    // The adapter receives the PLATFORM id of the original (mid), never the BMS id.
    expect(captured[0]!.replyToExternalId).toBe(original.externalMessageId);

    const row = await prisma.communicationMessage.findUniqueOrThrow({ where: { id: result.message.id } });
    expect(row.replyToMessageId).toBe(original.id);
    expect(row.replyToExternalId).toBe(original.externalMessageId);
    expect(row.replyToPreviewText).toBe('Customer writes');
    expect(row.replyToSenderName).toBe('Customer');
    expect(row.replyToMessageType).toBe('text');

    // The polling payload carries the same snapshot; legacy rows have none.
    const payload = await conversationMessages(admin, conversation.id, {});
    expect(payload.messages.find((m) => m.id === row.id)?.reply).toMatchObject({
      messageId: original.id,
      externalId: original.externalMessageId,
      previewText: 'Customer writes',
    });
    expect(payload.messages.find((m) => m.id === original.id)?.reply ?? null).toBeNull();
  });

  it('Instagram: a staff reply passes the original mid as replyToExternalId', async () => {
    const IG_ID = 'ig-account-reply';
    await connectMetaAccounts(
      admin,
      storeA,
      [{ platform: 'INSTAGRAM', externalAccountId: IG_ID, displayName: 'IG Reply Account', facebookPageId: 'ig-linked-page-reply', instagramAccountId: IG_ID, accessToken: 'ig-token-reply' }],
      { graphClient: mockGraphClient() },
    );
    await processMetaWebhookEvents([
      {
        accountExternalId: IG_ID,
        platform: 'INSTAGRAM',
        externalMessageId: 'ig_mid_original_1',
        direction: 'INBOUND',
        senderExternalId: 'igsid-reply-1',
        recipientExternalId: IG_ID,
        customerExternalId: 'igsid-reply-1',
        customerDisplayName: null,
        text: 'Hi from Instagram',
        messageType: 'text',
        sentAt: new Date(),
        attachments: [],
        replyToExternalMessageId: null,
      },
    ]);
    const conversation = await prisma.communicationConversation.findFirstOrThrow({ where: { identity: { externalUserId: 'igsid-reply-1' } } });
    const original = await latestInbound(conversation.id);
    const captured: Array<Record<string, unknown>> = [];
    const result = await sendConversationMessage(
      admin,
      { conversationId: conversation.id, requestId: 'req-reply-ig-1', text: 'Replying on Instagram', replyToMessageId: original.id },
      { adapters: capturingAdapters(captured) },
    );
    expect(result.message.status).toBe('SENT');
    expect(captured).toHaveLength(1);
    expect(captured[0]!.platform).toBe('INSTAGRAM');
    expect(captured[0]!.replyToExternalId).toBe('ig_mid_original_1');
  });

  it('WhatsApp: a staff reply passes the original wamid as replyToExternalId (context)', async () => {
    await connectWhatsAppAccount(
      admin,
      storeA,
      { wabaId: WABA_ID, phoneNumberId: WA_PHONE_ID, displayName: 'Store WA Reply', accessToken: 'wa-token-reply' },
      { graphClient: mockGraphClient() },
    );
    await processMetaWebhookEvents([
      {
        accountExternalId: WA_PHONE_ID,
        platform: 'WHATSAPP',
        externalMessageId: 'wamid.reply_orig1',
        direction: 'INBOUND',
        senderExternalId: '8801700000011',
        recipientExternalId: WA_PHONE_ID,
        customerExternalId: '8801700000011',
        customerDisplayName: null,
        text: 'Hello on WhatsApp',
        messageType: 'text',
        sentAt: new Date(),
        attachments: [],
        replyToExternalMessageId: null,
      },
    ]);
    const conversation = await prisma.communicationConversation.findFirstOrThrow({ where: { identity: { externalUserId: '8801700000011' } } });
    const original = await latestInbound(conversation.id);
    const captured: Array<Record<string, unknown>> = [];
    const result = await sendConversationMessage(
      admin,
      { conversationId: conversation.id, requestId: 'req-reply-wa-1', text: 'Replying on WhatsApp', replyToMessageId: original.id },
      { adapters: capturingAdapters(captured) },
    );
    expect(result.message.status).toBe('SENT');
    expect(captured).toHaveLength(1);
    expect(captured[0]!.platform).toBe('WHATSAPP');
    expect(captured[0]!.replyToExternalId).toBe('wamid.reply_orig1');
  });

  it('rejects reply targets from another conversation and provisional (pending) targets', async () => {
    const convA = await seedConversation(PAGE_A, 'psid-reply-2');
    const convB = await seedConversation(PAGE_A, 'psid-reply-3');
    const foreign = await latestInbound(convB.id);
    const captured: Array<Record<string, unknown>> = [];
    await expect(
      sendConversationMessage(admin, { conversationId: convA.id, requestId: 'req-reply-x-1', text: 'wrong thread', replyToMessageId: foreign.id }, { adapters: capturingAdapters(captured) }),
    ).rejects.toMatchObject({ code: 'VALIDATION' });
    expect(captured).toHaveLength(0);

    // A still-sending provisional row has no real provider id to quote.
    await prisma.communicationMessage.create({
      data: {
        conversationId: convA.id,
        externalMessageId: 'pending:req-reply-p',
        direction: 'OUTBOUND',
        status: 'SENDING',
        senderExternalId: PAGE_A,
        recipientExternalId: 'psid-reply-2',
        text: 'in flight',
        sentAt: new Date(),
        requestId: 'req-reply-p',
      },
    });
    const pending = await prisma.communicationMessage.findFirstOrThrow({ where: { conversationId: convA.id, externalMessageId: 'pending:req-reply-p' } });
    await expect(
      sendConversationMessage(admin, { conversationId: convA.id, requestId: 'req-reply-x-2', text: 'cannot quote that', replyToMessageId: pending.id }, { adapters: capturingAdapters(captured) }),
    ).rejects.toMatchObject({ code: 'VALIDATION' });
    expect(captured).toHaveLength(0);
  });

  it('webhook: a customer native reply resolves to the stored original with a snapshot', async () => {
    const conversation = await seedConversation(PAGE_A, 'psid-reply-4');
    const adapters = mockAdapters({ MESSENGER: { sendText: async () => ({ externalMessageId: 'm_ours_reply_1', status: 'SENT' as const }) } });
    const sent = await sendConversationMessage(admin, { conversationId: conversation.id, requestId: 'req-reply-ours-1', text: 'Our answer' }, { adapters });
    await processMetaWebhookEvents([{ ...inboundEvent(PAGE_A, 'psid-reply-4', 'm_customer_reply', 'Thanks, got it'), replyToExternalMessageId: 'm_ours_reply_1' }]);
    const row = await prisma.communicationMessage.findFirstOrThrow({ where: { conversationId: conversation.id, externalMessageId: 'm_customer_reply' } });
    expect(row.replyToMessageId).toBe(sent.message.id);
    expect(row.replyToExternalId).toBe('m_ours_reply_1');
    expect(row.replyToPreviewText).toBe('Our answer');
    expect(row.replyToSenderName?.trim()).toBeTruthy();
  });

  it('the quote snapshot survives deletion of the original message (SetNull, no cascade)', async () => {
    const conversation = await seedConversation(PAGE_A, 'psid-reply-5');
    const original = await latestInbound(conversation.id);
    const result = await sendConversationMessage(
      admin,
      { conversationId: conversation.id, requestId: 'req-reply-del-1', text: 'Quoting before cleanup', replyToMessageId: original.id },
      { adapters: mockAdapters() },
    );
    await prisma.communicationMessage.delete({ where: { id: original.id } });
    const row = await prisma.communicationMessage.findUniqueOrThrow({ where: { id: result.message.id } });
    expect(row.replyToMessageId).toBeNull();
    expect(row.replyToExternalId).toBe(original.externalMessageId);
    expect(row.replyToPreviewText).toBe('Customer writes');
    const payload = await conversationMessages(admin, conversation.id, {});
    expect(payload.messages.find((m) => m.id === row.id)?.reply?.previewText).toBe('Customer writes');
  });

  it('retrying a failed reply re-quotes the same original', async () => {
    const conversation = await seedConversation(PAGE_A, 'psid-reply-6');
    const original = await latestInbound(conversation.id);
    const captured: Array<Record<string, unknown>> = [];
    let failFirst = true;
    const make = (platform: 'MESSENGER') => ({
      platform,
      sendText: async (params: Record<string, unknown>) => {
        captured.push(params);
        if (failFirst) {
          failFirst = false;
          throw new MessagingSendError('500', 'temporary boom');
        }
        return { externalMessageId: 'm_retry_reply_1', status: 'SENT' as const };
      },
    });
    const adapters = { MESSENGER: make('MESSENGER'), INSTAGRAM: make('MESSENGER'), WHATSAPP: make('MESSENGER') } as unknown as MessagingAdapterSet;
    const first = await sendConversationMessage(
      admin,
      { conversationId: conversation.id, requestId: 'req-reply-retry-1', text: 'Retry me with quote', replyToMessageId: original.id },
      { adapters },
    );
    expect(first.message.status).toBe('FAILED');
    const retried = await retryFailedMessage(admin, first.message.id, { adapters });
    expect(retried.message.status).toBe('SENT');
    expect(captured).toHaveLength(2);
    expect(captured[1]!.replyToExternalId).toBe(original.externalMessageId);
    const row = await prisma.communicationMessage.findUniqueOrThrow({ where: { id: retried.message.id } });
    expect(row.replyToExternalId).toBe(original.externalMessageId);
    expect(row.replyToPreviewText).toBe('Customer writes');
    expect(row.retriedFromMessageId).toBe(first.message.id);
  });
});
