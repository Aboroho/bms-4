import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createHmac } from 'node:crypto';
import { createTestClient } from './setup';
import { createStore, createUserContext, resetDatabase, unique } from '../helpers/factories';
import type { SessionUser } from '@/lib/auth/session';
import { connectMetaAccounts, connectMetaPageManually, disconnectMetaAccount, removeMetaAccountFromSettings, retryMetaWebhookSubscription, testMetaAccountConnection } from '@/features/communications/application/commands/meta-accounts';
import { maybeFetchMessengerProfileAfterFirstMessage, retryMessengerProfileLookup } from '@/features/communications/application/commands/messenger-profile';
import { linkCommunicationIdentity, unlinkCommunicationIdentity } from '@/features/communications/application/commands/meta-identities';
import { processMetaWebhookEvents } from '@/features/communications/application/workflows/process-meta-webhook';
import { normalizeMetaWebhookPayload, type NormalizedMessageEvent } from '@/features/communications/domain/webhook-normalize';
import {
  customerCommunicationHistory,
  customerIdentities,
  orderCommunicationHistory,
} from '@/features/communications/application/queries/communication-history';
import { listCommunicationAccounts } from '@/features/communications/application/queries/meta-settings';
import { createMetaGraphClient, type MetaGraphClient } from '@/features/communications/infrastructure/meta-graph';
import { resolveConversationInboxLink } from '@/features/communications/infrastructure/inbox-resolver';
import { ConflictError, ForbiddenError, ValidationError } from '@/lib/errors';
import { nextDocumentNumberStandalone } from '@/lib/documents';
import { GET as webhookGet, POST as webhookPost } from '@/app/api/webhooks/meta/messaging/route';
import { GET as inboxLinkRouteGet } from '@/app/api/meta/inbox-link/[conversationId]/route';

/*
 * Meta messaging integration against the real database, with all Meta Graph
 * API interactions MOCKED — no network, no real Meta credentials.
 *
 * Covers the webhook pipeline (incoming messages and echoes, dedupe, unknown
 * accounts), identity matching, explicit link/unlink without silent
 * reassignment, the "ordercode:" convention including foreign-store,
 * nonexistent-code, database-id and ambiguous-code rejection, multi-store
 * account ownership, and server-side permission enforcement across store
 * boundaries.
 */

let prisma: PrismaClient;
let admin: SessionUser;
let storeA: string;
let storeB: string;

const PAGE_A = 'page-111';
const PAGE_B = 'page-222';
const IG_A = 'ig-17841400';

/**
 * A graph client whose Meta calls succeed without any network. Subscription
 * read-backs report the CONFIGURED app id (META_APP_ID is set in beforeAll):
 * verification is exact-app only, so the mock must represent THIS deployment's
 * app — a different app id must (and now does) fail verification.
 */
function mockGraphClient(overrides: Partial<MetaGraphClient> = {}): MetaGraphClient {
  const configuredAppId = () => process.env.META_APP_ID ?? 'mock-meta-app';
  return {
    exchangeCodeForToken: async () => ({ accessToken: 'mock-user-token', expiresIn: 3600 }),
    fetchPageCandidates: async () => ({ candidates: [], truncated: false, pagesWithoutToken: 0 }),
    fetchPageDetails: async ({ pageId }) => ({
      pageId,
      name: 'Mock Page',
      category: 'Shopping & retail',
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
    resolveConversationId: async () => ({ conversationId: 't_resolved_thread', metaInboxSelectedItemId: null, error: null }),
    fetchConversationMessages: async () => ({ messages: [], beforeCursor: null, afterCursor: null }),
    verifyWhatsAppNumber: async () => ({ displayPhoneNumber: '+8801...', verifiedName: 'Verified' }),
    subscribeWabaWebhooks: async () => undefined,
    fetchWhatsAppPhoneNumbers: async () => ({ numbers: [{ id: '109876543210987', displayPhoneNumber: '+8801700000000', verifiedName: 'Store' }], truncated: false }),
    fetchWabaAppSubscriptions: async () => [{ appId: configuredAppId() }],
    ...overrides,
  };
}

async function connectPage(storeId: string, pageId: string, displayName: string, platform: 'MESSENGER' | 'INSTAGRAM' = 'MESSENGER') {
  await connectMetaAccounts(
    admin,
    storeId,
    [
      {
        platform,
        externalAccountId: pageId,
        displayName,
        facebookPageId: platform === 'MESSENGER' ? pageId : 'linked-page',
        instagramAccountId: platform === 'INSTAGRAM' ? pageId : null,
        accessToken: `page-token-${pageId}`,
      },
    ],
    { graphClient: mockGraphClient() },
  );
  return prisma.communicationAccount.findUniqueOrThrow({
    where: { platform_externalAccountId: { platform, externalAccountId: pageId } },
  });
}

function inboundEvent(params: { accountId: string; pageId: string; psid: string; mid: string; text?: string; at?: number }): NormalizedMessageEvent {
  return {
    accountExternalId: params.pageId,
    platform: 'MESSENGER',
    externalMessageId: params.mid,
    direction: 'INBOUND',
    senderExternalId: params.psid,
    recipientExternalId: params.pageId,
    customerExternalId: params.psid,
    customerDisplayName: null,
    text: params.text ?? 'Hello',
    messageType: 'text',
    sentAt: new Date(params.at ?? Date.now()),
    attachments: [],
    replyToExternalMessageId: null,
    ...(params.accountId ? {} : {}),
  } as NormalizedMessageEvent;
}

function echoEvent(params: { pageId: string; psid: string; mid: string; text: string; at?: number }): NormalizedMessageEvent {
  return {
    accountExternalId: params.pageId,
    platform: 'MESSENGER',
    externalMessageId: params.mid,
    direction: 'OUTBOUND',
    senderExternalId: params.pageId,
    recipientExternalId: params.psid,
    customerExternalId: params.psid,
    customerDisplayName: null,
    text: params.text,
    messageType: 'text',
    sentAt: new Date(params.at ?? Date.now()),
    attachments: [],
    replyToExternalMessageId: null,
  };
}

function igEchoEvent(params: { igId: string; igsid: string; mid: string; text: string; at?: number }): NormalizedMessageEvent {
  return {
    accountExternalId: params.igId,
    platform: 'INSTAGRAM',
    externalMessageId: params.mid,
    direction: 'OUTBOUND',
    senderExternalId: params.igId,
    recipientExternalId: params.igsid,
    customerExternalId: params.igsid,
    customerDisplayName: null,
    text: params.text,
    messageType: 'text',
    sentAt: new Date(params.at ?? Date.now()),
    attachments: [],
    replyToExternalMessageId: null,
  };
}

async function createCustomer(name: string) {
  return prisma.customer.create({ data: { code: unique('CUS').toUpperCase().slice(0, 25), name } });
}

async function createOrderRow(storeId: string, customerId: string | null, code?: string) {
  return prisma.order.create({
    data: {
      // Real order codes minted by the repository's own generator
      // (ORD-######) unless a test needs a specific (e.g. case-variant) code.
      code: code ?? (await nextDocumentNumberStandalone('ORDER')),
      storeId,
      orderDate: new Date(),
      customerId,
      customerName: 'Order Customer',
    },
  });
}

/** A user holding exactly `storePermissions` in exactly `storeIds` (no super-admin shortcut). */
async function scopedUser(storeIds: string[], storePermissions: string[]): Promise<SessionUser> {
  const user = await createUserContext(prisma, { storePermissions, storeIds });
  return user;
}

beforeAll(() => {
  prisma = createTestClient();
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

describe('webhook endpoint (HTTP route)', () => {
  it('answers the GET handshake with the exact challenge and records verification', async () => {
    const url = 'http://localhost/api/webhooks/meta/messaging?hub.mode=subscribe&hub.verify_token=test-verify-token&hub.challenge=1158201444';
    const response = await webhookGet(new Request(url));
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/plain');
    expect(await response.text()).toBe('1158201444');
    // The successful handshake is recorded so the settings page can show it.
    const setting = await prisma.appSetting.findUnique({ where: { key: 'meta.messaging.webhook.verifiedAt' } });
    expect(setting?.value).toBeTruthy();
  });

  it('rejects an invalid verify token without revealing it', async () => {
    const url = 'http://localhost/api/webhooks/meta/messaging?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=123';
    const response = await webhookGet(new Request(url));
    expect(response.status).toBe(403);
    expect(await response.text()).not.toContain('wrong');
  });

  it('rejects unsigned and wrongly signed POSTs, then accepts a correctly signed delivery end to end', async () => {
    await connectPage(storeA, PAGE_A, 'Durponia BD');

    const payload = JSON.stringify({
      object: 'page',
      entry: [
        {
          id: PAGE_A,
          messaging: [{ sender: { id: 'psid-1' }, recipient: { id: PAGE_A }, timestamp: Date.now(), message: { mid: 'm-http-1', text: 'Hi from Facebook' } }],
        },
      ],
    });

    const unsigned = await webhookPost(new Request('http://localhost/api/webhooks/meta/messaging', { method: 'POST', body: payload }));
    expect(unsigned.status).toBe(401);

    const wrongSignature = await webhookPost(
      new Request('http://localhost/api/webhooks/meta/messaging', {
        method: 'POST',
        body: payload,
        headers: { 'x-hub-signature-256': `sha256=${createHmac('sha256', 'other-secret').update(payload).digest('hex')}` },
      }),
    );
    expect(wrongSignature.status).toBe(401);
    expect(await prisma.communicationMessage.count()).toBe(0);

    const goodSignature = `sha256=${createHmac('sha256', 'test-app-secret').update(payload).digest('hex')}`;
    const accepted = await webhookPost(
      new Request('http://localhost/api/webhooks/meta/messaging', { method: 'POST', body: payload, headers: { 'x-hub-signature-256': goodSignature } }),
    );
    expect(accepted.status).toBe(200);
    expect(await accepted.json()).toMatchObject({ accepted: true, stored: 1 });

    const message = await prisma.communicationMessage.findFirstOrThrow({ where: { externalMessageId: 'm-http-1' } });
    expect(message.direction).toBe('INBOUND');
    expect(message.text).toBe('Hi from Facebook');
    // The store comes from the CONNECTED ACCOUNT, never from the payload.
    const account = await prisma.communicationAccount.findFirstOrThrow({ where: { externalAccountId: PAGE_A } });
    expect(account.storeId).toBe(storeA);
  });
});

describe('message processing pipeline', () => {
  it('stores incoming messages, dedupes duplicate deliveries and ignores unknown accounts', async () => {
    await connectPage(storeA, PAGE_A, 'Page A');

    const first = await processMetaWebhookEvents([inboundEvent({ accountId: 'x', pageId: PAGE_A, psid: 'psid-1', mid: 'm-1', text: 'First' })]);
    expect(first).toMatchObject({ stored: 1, duplicates: 0 });

    const duplicate = await processMetaWebhookEvents([inboundEvent({ accountId: 'x', pageId: PAGE_A, psid: 'psid-1', mid: 'm-1', text: 'First' })]);
    expect(duplicate).toMatchObject({ stored: 0, duplicates: 1 });
    expect(await prisma.communicationMessage.count()).toBe(1);

    const unknown = await processMetaWebhookEvents([inboundEvent({ accountId: 'x', pageId: 'page-unknown', psid: 'psid-9', mid: 'm-9' })]);
    expect(unknown).toMatchObject({ stored: 0, unknownAccounts: 1 });

    // A Messenger PSID on one Page is scoped to that Page: the SAME PSID string
    // on another connected account is a DIFFERENT identity.
    await connectPage(storeA, 'page-333', 'Page C');
    await processMetaWebhookEvents([inboundEvent({ accountId: 'x', pageId: 'page-333', psid: 'psid-1', mid: 'm-2', text: 'Same psid, other page' })]);
    const identities = await prisma.communicationIdentity.findMany({ where: { externalUserId: 'psid-1' } });
    expect(identities).toHaveLength(2);
    expect(identities[0]!.accountId).not.toBe(identities[1]!.accountId);
  });

  it('keeps one customer per PSID with several identities and never auto-matches by name', async () => {
    const accountA = await connectPage(storeA, PAGE_A, 'Page A');
    await connectPage(storeA, IG_A, 'IG Account', 'INSTAGRAM');
    const customer = await createCustomer('Rahim Uddin');

    await processMetaWebhookEvents([
      inboundEvent({ accountId: accountA.id, pageId: PAGE_A, psid: 'psid-7', mid: 'm-10', text: 'Assalamu alaikum' }),
      {
        accountExternalId: IG_A,
        platform: 'INSTAGRAM',
        externalMessageId: 'm-11',
        direction: 'INBOUND',
        senderExternalId: 'igsid-7',
        recipientExternalId: IG_A,
        customerExternalId: 'igsid-7',
        customerDisplayName: null,
        text: 'Instagram hello',
        messageType: 'text',
        sentAt: new Date(),
        attachments: [],
        replyToExternalMessageId: null,
      },
    ]);

    // Same display-name-ish customer exists, but identities are NOT auto-linked.
    const identities = await prisma.communicationIdentity.findMany();
    expect(identities).toHaveLength(2);
    expect(identities.every((identity) => identity.customerId === null)).toBe(true);

    // Explicitly link BOTH identities to the one customer — a customer may have many identities.
    await linkCommunicationIdentity(admin, { identityId: identities[0]!.id, customerId: customer.id });
    await linkCommunicationIdentity(admin, { identityId: identities[1]!.id, customerId: customer.id });
    const linked = await customerIdentities(admin, customer.id);
    expect(linked).toHaveLength(2);
    expect(new Set(linked.map((identity) => identity.platform))).toEqual(new Set(['MESSENGER', 'INSTAGRAM']));
  });

  it('never silently reassigns a linked identity — explicit unlink then link instead', async () => {
    const account = await connectPage(storeA, PAGE_A, 'Page A');
    await processMetaWebhookEvents([inboundEvent({ accountId: account.id, pageId: PAGE_A, psid: 'psid-5', mid: 'm-20' })]);
    const identity = await prisma.communicationIdentity.findFirstOrThrow({ where: { externalUserId: 'psid-5' } });
    const customerOne = await createCustomer('Customer One');
    const customerTwo = await createCustomer('Customer Two');

    await linkCommunicationIdentity(admin, { identityId: identity.id, customerId: customerOne.id });
    await expect(linkCommunicationIdentity(admin, { identityId: identity.id, customerId: customerTwo.id })).rejects.toMatchObject({ code: 'CONFLICT' });
    // The link is untouched by the rejected reassignment.
    expect((await prisma.communicationIdentity.findUniqueOrThrow({ where: { id: identity.id } })).customerId).toBe(customerOne.id);

    // Reassignment happens only as explicit unlink → link.
    await unlinkCommunicationIdentity(admin, identity.id);
    await linkCommunicationIdentity(admin, { identityId: identity.id, customerId: customerTwo.id });
    expect((await prisma.communicationIdentity.findUniqueOrThrow({ where: { id: identity.id } })).customerId).toBe(customerTwo.id);
  });

  it('stores attachment metadata without downloading media', async () => {
    await connectPage(storeA, PAGE_A, 'Page A');
    const events = normalizeMetaWebhookPayload({
      object: 'page',
      entry: [
        {
          id: PAGE_A,
          messaging: [
            {
              sender: { id: 'psid-3' },
              recipient: { id: PAGE_A },
              timestamp: Date.now(),
              message: { mid: 'm-att-1', attachments: [{ id: 'a-1', type: 'image', payload: { url: 'https://cdn.example/x.jpg' } }] },
            },
          ],
        },
      ],
    }).events;
    await processMetaWebhookEvents(events);
    const attachment = await prisma.communicationAttachment.findFirstOrThrow();
    expect(attachment).toMatchObject({ type: 'image', url: 'https://cdn.example/x.jpg', externalAttachmentId: 'a-1' });
  });

  it('ignores events for disconnected accounts', async () => {
    const account = await connectPage(storeA, PAGE_A, 'Page A');
    await disconnectMetaAccount(admin, account.id);
    const result = await processMetaWebhookEvents([inboundEvent({ accountId: account.id, pageId: PAGE_A, psid: 'psid-1', mid: 'm-30' })]);
    expect(result.unknownAccounts).toBe(1);
    expect(await prisma.communicationMessage.count()).toBe(0);
  });
});

describe('the ordercode: convention', () => {
  it('links the identity to the order customer from an outgoing Messenger echo and associates the message and conversation', async () => {
    await connectPage(storeA, PAGE_A, 'Page A');
    const customer = await createCustomer('Order Customer');
    const order = await createOrderRow(storeA, customer.id);

    const result = await processMetaWebhookEvents([
      echoEvent({ pageId: PAGE_A, psid: 'psid-11', mid: 'm-40', text: `ordercode:${order.code} Your parcel ships tomorrow` }),
    ]);
    expect(result).toMatchObject({ stored: 1, orderMatches: 1 });

    const identity = await prisma.communicationIdentity.findFirstOrThrow({ where: { externalUserId: 'psid-11' } });
    expect(identity.customerId).toBe(customer.id);
    const message = await prisma.communicationMessage.findFirstOrThrow({ where: { externalMessageId: 'm-40' } });
    expect(message).toMatchObject({ direction: 'OUTBOUND', orderReference: order.code, isSystemReference: true, orderId: order.id });
    const conversation = await prisma.communicationConversation.findFirstOrThrow({ where: { identityId: identity.id } });
    expect(conversation.orderId).toBe(order.id);
  });

  it('matches an outgoing Instagram echo the same way', async () => {
    await connectPage(storeA, IG_A, 'IG A', 'INSTAGRAM');
    const customer = await createCustomer('IG Order Customer');
    const order = await createOrderRow(storeA, customer.id);

    const result = await processMetaWebhookEvents([
      igEchoEvent({ igId: IG_A, igsid: 'igsid-11', mid: 'ig-m-40', text: `ordercode:${order.code}` }),
    ]);
    expect(result).toMatchObject({ stored: 1, orderMatches: 1 });

    const message = await prisma.communicationMessage.findFirstOrThrow({ where: { externalMessageId: 'ig-m-40' } });
    expect(message).toMatchObject({ orderReference: order.code, isSystemReference: true, orderId: order.id });
    const identity = await prisma.communicationIdentity.findFirstOrThrow({ where: { externalUserId: 'igsid-11' } });
    expect(identity.customerId).toBe(customer.id);
    const conversation = await prisma.communicationConversation.findFirstOrThrow({ where: { identityId: identity.id } });
    expect(conversation.orderId).toBe(order.id);
  });

  it('resolves codes case-insensitively and tolerates leading whitespace', async () => {
    await connectPage(storeA, PAGE_A, 'Page A');
    const customer = await createCustomer('Case Customer');
    const order = await createOrderRow(storeA, customer.id);

    const result = await processMetaWebhookEvents([
      echoEvent({ pageId: PAGE_A, psid: 'psid-11b', mid: 'm-40b', text: `  ordercode:${order.code.toLowerCase()}` }),
    ]);
    expect(result).toMatchObject({ stored: 1, orderMatches: 1 });
    const message = await prisma.communicationMessage.findFirstOrThrow({ where: { externalMessageId: 'm-40b' } });
    expect(message.orderId).toBe(order.id);
  });

  it('rejects nonexistent codes, foreign-store codes and database ids — storing the messages flagged but unlinked', async () => {
    await connectPage(storeA, PAGE_A, 'Page A');
    const customer = await createCustomer('Local Customer');
    const order = await createOrderRow(storeA, customer.id);
    const otherStoreCustomer = await createCustomer('Foreign Customer');
    const foreignOrder = await createOrderRow(storeB, otherStoreCustomer.id);

    const nonexistent = await processMetaWebhookEvents([echoEvent({ pageId: PAGE_A, psid: 'psid-12', mid: 'm-41', text: 'ordercode:ORD-999999' })]);
    expect(nonexistent).toMatchObject({ stored: 1, orderMatches: 0 });

    const foreign = await processMetaWebhookEvents([echoEvent({ pageId: PAGE_A, psid: 'psid-12', mid: 'm-42', text: `ordercode:${foreignOrder.code}` })]);
    expect(foreign).toMatchObject({ stored: 1, orderMatches: 0 });

    // The internal database ID is NEVER a valid reference token — not after
    // ordercode:, and not after the legacy orderid: alias either.
    const dbIdAsCode = await processMetaWebhookEvents([echoEvent({ pageId: PAGE_A, psid: 'psid-12', mid: 'm-42b', text: `ordercode:${order.id}` })]);
    expect(dbIdAsCode).toMatchObject({ stored: 1, orderMatches: 0 });
    const dbIdLegacy = await processMetaWebhookEvents([echoEvent({ pageId: PAGE_A, psid: 'psid-12', mid: 'm-42c', text: `orderid:${order.id}` })]);
    expect(dbIdLegacy).toMatchObject({ stored: 1, orderMatches: 0 });

    // Messages are stored and flagged, but nothing was linked or matched.
    expect(await prisma.communicationMessage.count({ where: { isSystemReference: true } })).toBe(4);
    expect(await prisma.communicationMessage.count({ where: { orderId: { not: null } } })).toBe(0);
    const identity = await prisma.communicationIdentity.findFirstOrThrow({ where: { externalUserId: 'psid-12' } });
    expect(identity.customerId).toBeNull();
    const conversation = await prisma.communicationConversation.findFirstOrThrow({ where: { identityId: identity.id } });
    expect(conversation.orderId).toBeNull();
  });

  it('treats the legacy orderid: prefix as an order code for compatibility', async () => {
    await connectPage(storeA, PAGE_A, 'Page A');
    const customer = await createCustomer('Legacy Customer');
    const order = await createOrderRow(storeA, customer.id);

    const result = await processMetaWebhookEvents([
      echoEvent({ pageId: PAGE_A, psid: 'psid-12b', mid: 'm-41b', text: `orderid:${order.code}` }),
    ]);
    expect(result).toMatchObject({ stored: 1, orderMatches: 1 });
    const message = await prisma.communicationMessage.findFirstOrThrow({ where: { externalMessageId: 'm-41b' } });
    expect(message).toMatchObject({ orderReference: order.code, isSystemReference: true, orderId: order.id });
  });

  it('resolves identical codes in different stores only within the connected store', async () => {
    await connectPage(storeA, PAGE_A, 'Page A');
    const customerA = await createCustomer('Store A Customer');
    const customerB = await createCustomer('Store B Customer');
    // Order.code is globally unique, so the same logical code in another
    // store can only exist as a case variant — matching must still pick the
    // connected store's order, never the other store's.
    const orderA = await createOrderRow(storeA, customerA.id, 'ORD-770001');
    await createOrderRow(storeB, customerB.id, 'ord-770001');

    const result = await processMetaWebhookEvents([
      echoEvent({ pageId: PAGE_A, psid: 'psid-12c', mid: 'm-41c', text: 'ordercode:ORD-770001' }),
    ]);
    expect(result).toMatchObject({ stored: 1, orderMatches: 1 });
    const message = await prisma.communicationMessage.findFirstOrThrow({ where: { externalMessageId: 'm-41c' } });
    expect(message.orderId).toBe(orderA.id);
    const identity = await prisma.communicationIdentity.findFirstOrThrow({ where: { externalUserId: 'psid-12c' } });
    expect(identity.customerId).toBe(customerA.id);
  });

  it('fails safely when the code is ambiguous within the connected store', async () => {
    await connectPage(storeA, PAGE_A, 'Page A');
    const customer = await createCustomer('Ambiguous Customer');
    await createOrderRow(storeA, customer.id, 'AMB-100');
    await createOrderRow(storeA, customer.id, 'amb-100');

    const result = await processMetaWebhookEvents([
      echoEvent({ pageId: PAGE_A, psid: 'psid-12d', mid: 'm-41d', text: 'ordercode:AMB-100' }),
    ]);
    expect(result).toMatchObject({ stored: 1, orderMatches: 0 });
    const message = await prisma.communicationMessage.findFirstOrThrow({ where: { externalMessageId: 'm-41d' } });
    expect(message.orderId).toBeNull();
    expect(message.isSystemReference).toBe(true);
    const identity = await prisma.communicationIdentity.findFirstOrThrow({ where: { externalUserId: 'psid-12d' } });
    expect(identity.customerId).toBeNull();
  });

  it('records a link conflict instead of reassigning an identity already linked to a different customer — once, even on redelivery', async () => {
    await connectPage(storeA, PAGE_A, 'Page A');
    const customerOne = await createCustomer('Customer One');
    const customerTwo = await createCustomer('Customer Two');
    const order = await createOrderRow(storeA, customerTwo.id);

    // Establish the identity linked to customer ONE first.
    await processMetaWebhookEvents([inboundEvent({ accountId: 'x', pageId: PAGE_A, psid: 'psid-13', mid: 'm-43', text: 'Hello' })]);
    const identity = await prisma.communicationIdentity.findFirstOrThrow({ where: { externalUserId: 'psid-13' } });
    await linkCommunicationIdentity(admin, { identityId: identity.id, customerId: customerOne.id });

    // Now an ordercode: echo arrives for an order of customer TWO — twice
    // (duplicate delivery must not duplicate the conflict record).
    const echo = echoEvent({ pageId: PAGE_A, psid: 'psid-13', mid: 'm-44', text: `ordercode:${order.code}` });
    await processMetaWebhookEvents([echo]);
    await processMetaWebhookEvents([echo]);

    const after = await prisma.communicationIdentity.findUniqueOrThrow({ where: { id: identity.id } });
    expect(after.customerId).toBe(customerOne.id); // unchanged — never reassigned silently
    const metadata = after.metadata as { linkConflicts?: Array<{ orderId: string }> } | null;
    expect(metadata?.linkConflicts).toHaveLength(1);
    expect(metadata?.linkConflicts?.[0]?.orderId).toBe(order.id);
    // The message itself is still associated with the order.
    const message = await prisma.communicationMessage.findFirstOrThrow({ where: { externalMessageId: 'm-44' } });
    expect(message.orderId).toBe(order.id);
  });

  it('never applies order matching to INBOUND customer messages', async () => {
    await connectPage(storeA, PAGE_A, 'Page A');
    const customer = await createCustomer('Clever Customer');
    const order = await createOrderRow(storeA, customer.id);
    const result = await processMetaWebhookEvents([inboundEvent({ accountId: 'x', pageId: PAGE_A, psid: 'psid-14', mid: 'm-45', text: `ordercode:${order.code}` })]);
    expect(result.orderMatches).toBe(0);
    const message = await prisma.communicationMessage.findFirstOrThrow({ where: { externalMessageId: 'm-45' } });
    expect(message.isSystemReference).toBe(false);
    expect(message.orderId).toBeNull();
  });

  it('associates individual messages with different orders in one conversation without overwriting the conversation link', async () => {
    await connectPage(storeA, PAGE_A, 'Page A');
    const customer = await createCustomer('Multi Order Customer');
    const orderOne = await createOrderRow(storeA, customer.id);
    const orderTwo = await createOrderRow(storeA, customer.id);

    await processMetaWebhookEvents([
      echoEvent({ pageId: PAGE_A, psid: 'psid-16', mid: 'm-60', text: `ordercode:${orderOne.code}` }),
      echoEvent({ pageId: PAGE_A, psid: 'psid-16', mid: 'm-61', text: `ordercode:${orderTwo.code}` }),
    ]);

    const first = await prisma.communicationMessage.findFirstOrThrow({ where: { externalMessageId: 'm-60' } });
    const second = await prisma.communicationMessage.findFirstOrThrow({ where: { externalMessageId: 'm-61' } });
    expect(first.orderId).toBe(orderOne.id);
    expect(second.orderId).toBe(orderTwo.id);
    const conversation = await prisma.communicationConversation.findFirstOrThrow({
      where: { identity: { externalUserId: 'psid-16' } },
    });
    expect(conversation.orderId).toBe(orderOne.id); // first association wins, never overwritten
  });

  it('applies matching when an echo reconciles a provisional composer send', async () => {
    await connectPage(storeA, PAGE_A, 'Page A');
    const customer = await createCustomer('Reconcile Customer');
    const order = await createOrderRow(storeA, customer.id);

    // Seed the conversation, then stand in for an in-flight composer send.
    await processMetaWebhookEvents([inboundEvent({ accountId: 'x', pageId: PAGE_A, psid: 'psid-17', mid: 'm-70', text: 'Hello' })]);
    const conversation = await prisma.communicationConversation.findFirstOrThrow({
      where: { identity: { externalUserId: 'psid-17' } },
    });
    const text = `ordercode:${order.code} Ships today`;
    const provisional = await prisma.communicationMessage.create({
      data: {
        conversationId: conversation.id,
        externalMessageId: 'pending:req-oc-1',
        direction: 'OUTBOUND',
        status: 'SENDING',
        senderExternalId: PAGE_A,
        recipientExternalId: 'psid-17',
        messageType: 'text',
        text,
        sentAt: new Date(),
      },
    });

    await processMetaWebhookEvents([echoEvent({ pageId: PAGE_A, psid: 'psid-17', mid: 'm-71', text })]);

    const merged = await prisma.communicationMessage.findUniqueOrThrow({ where: { id: provisional.id } });
    expect(merged.externalMessageId).toBe('m-71');
    expect(merged).toMatchObject({ orderReference: order.code, isSystemReference: true, orderId: order.id });
    expect(await prisma.communicationMessage.count({ where: { conversationId: conversation.id, externalMessageId: 'm-71' } })).toBe(1);
  });

  it('repairs a missing order link when a duplicate delivery arrives', async () => {
    await connectPage(storeA, PAGE_A, 'Page A');
    const customer = await createCustomer('Repair Customer');
    const order = await createOrderRow(storeA, customer.id);

    await processMetaWebhookEvents([inboundEvent({ accountId: 'x', pageId: PAGE_A, psid: 'psid-18', mid: 'm-80', text: 'Hi' })]);
    const conversation = await prisma.communicationConversation.findFirstOrThrow({
      where: { identity: { externalUserId: 'psid-18' } },
    });
    // Simulate an earlier attempt that stored the echo but crashed before
    // applying the order link.
    await prisma.communicationMessage.create({
      data: {
        conversationId: conversation.id,
        externalMessageId: 'm-81',
        direction: 'OUTBOUND',
        status: 'SENT',
        senderExternalId: PAGE_A,
        recipientExternalId: 'psid-18',
        messageType: 'text',
        text: `ordercode:${order.code}`,
        orderReference: order.code,
        isSystemReference: true,
        sentAt: new Date(),
      },
    });

    const result = await processMetaWebhookEvents([
      echoEvent({ pageId: PAGE_A, psid: 'psid-18', mid: 'm-81', text: `ordercode:${order.code}` }),
    ]);
    expect(result.duplicates).toBe(1);
    const message = await prisma.communicationMessage.findFirstOrThrow({ where: { externalMessageId: 'm-81' } });
    expect(message.orderId).toBe(order.id);
    const identity = await prisma.communicationIdentity.findFirstOrThrow({ where: { externalUserId: 'psid-18' } });
    expect(identity.customerId).toBe(customer.id);
  });

  it('hides the reference message from normal history display while keeping it stored', async () => {
    await connectPage(storeA, PAGE_A, 'Page A');
    const customer = await createCustomer('History Customer');
    const order = await createOrderRow(storeA, customer.id);

    await processMetaWebhookEvents([
      inboundEvent({ accountId: 'x', pageId: PAGE_A, psid: 'psid-15', mid: 'm-50', text: 'Where is my order?', at: Date.now() - 2000 }),
      echoEvent({ pageId: PAGE_A, psid: 'psid-15', mid: 'm-51', text: `ordercode:${order.code}`, at: Date.now() - 1000 }),
      echoEvent({ pageId: PAGE_A, psid: 'psid-15', mid: 'm-52', text: 'It ships tomorrow, thanks!', at: Date.now() }),
    ]);

    const history = await orderCommunicationHistory(admin, order.id);
    expect(history.conversations).toHaveLength(1);
    const texts = history.conversations[0]!.messages.map((message) => message.text);
    expect(texts).toContain('Where is my order?');
    expect(texts).toContain('It ships tomorrow, thanks!');
    expect(texts.some((text) => text?.startsWith('ordercode:'))).toBe(false);
    // Stored, though — traceability is preserved.
    expect(await prisma.communicationMessage.count({ where: { isSystemReference: true } })).toBe(1);
  });
});

describe('conversation history visibility and store boundaries', () => {
  it('returns only conversations from stores where the viewer holds communications.history.view', async () => {
    const accountA = await connectPage(storeA, PAGE_A, 'Page A');
    const accountB = await connectPage(storeB, PAGE_B, 'Page B');
    const customer = await createCustomer('Shared Customer');

    await processMetaWebhookEvents([
      inboundEvent({ accountId: accountA.id, pageId: PAGE_A, psid: 'psid-20', mid: 'm-60', text: 'Store A conversation' }),
      inboundEvent({ accountId: accountB.id, pageId: PAGE_B, psid: 'psid-21', mid: 'm-61', text: 'Store B conversation' }),
    ]);
    for (const psid of ['psid-20', 'psid-21']) {
      const identity = await prisma.communicationIdentity.findFirstOrThrow({ where: { externalUserId: psid } });
      await linkCommunicationIdentity(admin, { identityId: identity.id, customerId: customer.id });
    }

    // The super admin sees both stores.
    const adminHistory = await customerCommunicationHistory(admin, customer.id);
    expect(adminHistory.conversations).toHaveLength(2);

    // A viewer scoped to store A only sees store A's conversation — even though
    // the customer (a global record) has conversations in both stores.
    const storeAViewer = await scopedUser([storeA], ['communications.history.view']);
    const viewerHistory = await customerCommunicationHistory(storeAViewer, customer.id);
    expect(viewerHistory.conversations).toHaveLength(1);
    expect(viewerHistory.conversations[0]!.storeName).toBe('Store A');
    expect(viewerHistory.canManageIdentities).toBe(false);

    // A viewer without the permission at all sees nothing.
    const noPermission = await scopedUser([storeA], []);
    expect((await customerCommunicationHistory(noPermission, customer.id)).conversations).toHaveLength(0);

    // Order history respects the same store filter.
    const orderA = await createOrderRow(storeA, customer.id);
    const conversationA = await prisma.communicationConversation.findFirstOrThrow({ where: { accountId: accountA.id } });
    await prisma.communicationConversation.update({ where: { id: conversationA.id }, data: { orderId: orderA.id } });
    expect((await orderCommunicationHistory(storeAViewer, orderA.id)).conversations).toHaveLength(1);
    const storeBViewer = await scopedUser([storeB], ['communications.history.view']);
    expect((await orderCommunicationHistory(storeBViewer, orderA.id)).conversations).toHaveLength(0);
  });

  it('builds inbox links from stored data only, with a click-time resolver and honest fallbacks', async () => {
    const account = await connectPage(storeA, PAGE_A, 'Page A');
    const customer = await createCustomer('Inbox Customer');
    await processMetaWebhookEvents([inboundEvent({ accountId: account.id, pageId: PAGE_A, psid: 'psid-30', mid: 'm-70', text: 'Hi' })]);
    const identity = await prisma.communicationIdentity.findFirstOrThrow({ where: { externalUserId: 'psid-30' } });
    await linkCommunicationIdentity(admin, { identityId: identity.id, customerId: customer.id });
    const conversation = await prisma.communicationConversation.findFirstOrThrow({ where: { accountId: account.id } });

    // Connected account, no resolved thread yet: the link points at the
    // click-time resolver route — pages never call the Graph API while rendering.
    const unresolved = await customerCommunicationHistory(admin, customer.id);
    expect(unresolved.conversations[0]!.inboxUrl).toBe(`/api/meta/inbox-link/${conversation.id}`);

    // A Graph conversation ID alone must NEVER become selected_item_id: the
    // t_... id identifies the thread for Graph API calls, it is not a
    // Business Suite inbox item ID. With only it cached, the link is the
    // general business-scoped Page inbox — honest, never misleading.
    await prisma.communicationAccount.update({ where: { id: account.id }, data: { metaBusinessId: '1029384756' } });
    await prisma.communicationConversation.update({ where: { id: conversation.id }, data: { externalConversationId: 't_real_thread' } });
    const graphOnly = await customerCommunicationHistory(admin, customer.id);
    expect(graphOnly.conversations[0]!.inboxUrl).toContain('asset_id=');
    expect(graphOnly.conversations[0]!.inboxUrl).toContain('nav_ref=manage_page_ap_plus_inbox_message_button');
    expect(graphOnly.conversations[0]!.inboxUrl).not.toContain('selected_item_id');
    expect(graphOnly.conversations[0]!.inboxUrl).not.toContain('t_real_thread');

    // With the separate Business Suite item ID stored, the direct thread
    // link appears — aimed by the item ID, with the Graph ID kept out of it.
    await prisma.communicationConversation.update({ where: { id: conversation.id }, data: { metaInboxSelectedItemId: '61595951237043' } });
    const withThread = await customerCommunicationHistory(admin, customer.id);
    expect(withThread.conversations[0]!.inboxUrl).toContain('selected_item_id=61595951237043');
    expect(withThread.conversations[0]!.inboxUrl).not.toContain('t_real_thread');

    // Verified URLs take priority over everything constructed.
    await prisma.communicationConversation.update({ where: { id: conversation.id }, data: { verifiedInboxUrl: 'https://business.facebook.com/latest/inbox/all?verified=1' } });
    const verified = await customerCommunicationHistory(admin, customer.id);
    expect(verified.conversations[0]!.inboxUrl).toBe('https://business.facebook.com/latest/inbox/all?verified=1');

    // A disconnected account has no credentials: no resolver route, just the
    // plain asset-inbox fallback built from stored fields.
    await prisma.communicationConversation.update({ where: { id: conversation.id }, data: { verifiedInboxUrl: null, externalConversationId: null, metaInboxSelectedItemId: null } });
    await disconnectMetaAccount(admin, account.id);
    const disconnected = await customerCommunicationHistory(admin, customer.id);
    expect(disconnected.conversations[0]!.inboxUrl).toContain('asset_id=');
    expect(disconnected.conversations[0]!.inboxUrl).not.toContain('/api/meta/inbox-link/');
  });

  it('resolves and caches the real conversation thread on click, falling back honestly', async () => {
    const account = await connectPage(storeA, PAGE_A, 'Page A');
    await prisma.communicationAccount.update({ where: { id: account.id }, data: { metaBusinessId: '1029384756' } });
    await processMetaWebhookEvents([inboundEvent({ accountId: account.id, pageId: PAGE_A, psid: 'psid-31', mid: 'm-71', text: 'Hello' })]);
    const conversation = await prisma.communicationConversation.findFirstOrThrow({ where: { accountId: account.id } });

    // First click: the (mocked) Conversations API returns BOTH identifiers —
    // the Graph conversation ID and, from its inbox link, the Business
    // Suite item ID. Both are cached independently; only the item ID is
    // used as selected_item_id, never the t_... Graph ID.
    const graphCalls: string[] = [];
    const graph = mockGraphClient({
      resolveConversationId: async (params) => {
        graphCalls.push(params.participantId);
        return { conversationId: 't_from_api', metaInboxSelectedItemId: '61595951237043', error: null };
      },
    });
    const first = await resolveConversationInboxLink(conversation.id, { graphClient: graph });
    expect(first?.kind).toBe('THREAD');
    expect(first?.url).toContain('selected_item_id=61595951237043');
    expect(first?.url).toContain('nav_ref=manage_page_ap_plus_inbox_message_button');
    expect(first?.url).not.toContain('t_from_api');
    expect(graphCalls).toEqual(['psid-31']);
    const storedFirst = await prisma.communicationConversation.findUniqueOrThrow({ where: { id: conversation.id } });
    expect(storedFirst.externalConversationId).toBe('t_from_api');
    expect(storedFirst.metaInboxSelectedItemId).toBe('61595951237043');

    // Second click: both identifiers are cached — the Graph API is NOT called again.
    const second = await resolveConversationInboxLink(conversation.id, { graphClient: graph });
    expect(second?.url).toContain('selected_item_id=61595951237043');
    expect(graphCalls).toEqual(['psid-31']);

    // With only the Graph conversation ID cached, the resolver asks again
    // (either identifier missing) — but a link-less response fabricates NO
    // item ID: the link degrades to the general Page inbox.
    await prisma.communicationConversation.update({ where: { id: conversation.id }, data: { metaInboxSelectedItemId: null } });
    const linklessGraph = mockGraphClient({
      resolveConversationId: async (params) => {
        graphCalls.push(params.participantId);
        return { conversationId: 't_from_api', metaInboxSelectedItemId: null, error: null };
      },
    });
    const linkless = await resolveConversationInboxLink(conversation.id, { graphClient: linklessGraph });
    expect(linkless?.kind).toBe('ASSET_INBOX');
    expect(linkless?.url).not.toContain('selected_item_id');
    expect(linkless?.url).not.toContain('t_from_api');
    expect(graphCalls).toEqual(['psid-31', 'psid-31']);
    const storedLinkless = await prisma.communicationConversation.findUniqueOrThrow({ where: { id: conversation.id } });
    expect(storedLinkless.externalConversationId).toBe('t_from_api');
    expect(storedLinkless.metaInboxSelectedItemId).toBeNull();

    // A refusing Conversations API degrades to the asset-inbox fallback, never a broken link.
    await prisma.communicationConversation.update({ where: { id: conversation.id }, data: { externalConversationId: null } });
    const refusingGraph = mockGraphClient({ resolveConversationId: async () => ({ conversationId: null, metaInboxSelectedItemId: null, error: null }) });
    const fallback = await resolveConversationInboxLink(conversation.id, { graphClient: refusingGraph });
    expect(fallback?.kind).toBe('ASSET_INBOX');
    expect(fallback?.url).toContain('asset_id=');
    const storedRefused = await prisma.communicationConversation.findUniqueOrThrow({ where: { id: conversation.id } });
    expect(storedRefused.externalConversationId).toBeNull();
    expect(storedRefused.metaInboxSelectedItemId).toBeNull();

    // The route itself enforces authorization and redirects when resolvable.
    await prisma.communicationConversation.update({ where: { id: conversation.id }, data: { externalConversationId: 't_cached' } });
    const forbidden = await inboxLinkRouteGet(new Request('http://localhost/x') as never, { params: Promise.resolve({ conversationId: conversation.id }) });
    expect(forbidden.status).toBe(401); // no signed-in user in this context
  });
});

describe('account management and permission enforcement', () => {
  it('refuses to connect the same Page to a second store until it is disconnected there', async () => {
    await connectPage(storeA, PAGE_A, 'Page A');
    await expect(connectPage(storeB, PAGE_A, 'Page A again')).rejects.toMatchObject({ code: 'CONFLICT' });
    // The Page stays in store A.
    const account = await prisma.communicationAccount.findFirstOrThrow({ where: { externalAccountId: PAGE_A } });
    expect(account.storeId).toBe(storeA);

    // Explicit disconnect, then the move is allowed.
    await disconnectMetaAccount(admin, account.id);
    await connectPage(storeB, PAGE_A, 'Page A moved');
    expect((await prisma.communicationAccount.findFirstOrThrow({ where: { externalAccountId: PAGE_A } })).storeId).toBe(storeB);
  });

  it('keeps multiple Pages and Instagram accounts per store, independent across stores', async () => {
    await connectPage(storeA, PAGE_A, 'Page A');
    await connectPage(storeA, 'page-444', 'Page A2');
    await connectPage(storeA, IG_A, 'IG A', 'INSTAGRAM');
    await connectPage(storeB, PAGE_B, 'Page B');

    const inA = await listCommunicationAccounts(storeA);
    const inB = await listCommunicationAccounts(storeB);
    expect(inA).toHaveLength(3);
    expect(inB).toHaveLength(1);
    // Views never carry tokens — only a masked credentials marker.
    expect(JSON.stringify(inA)).not.toContain('page-token-');
    expect(inA[0]!.credentialsConfigured).toBe(true);
  });

  it('enforces meta.settings.manage in the account’s own store', async () => {
    const managerA = await scopedUser([storeA], ['meta.settings.view', 'meta.settings.manage']);
    const viewOnlyA = await scopedUser([storeA], ['meta.settings.view']);
    const managerB = await scopedUser([storeB], ['meta.settings.view', 'meta.settings.manage']);

    // A manager of store A can connect there…
    await connectMetaAccounts(
      managerA,
      storeA,
      [{ platform: 'MESSENGER', externalAccountId: PAGE_A, displayName: 'Page A', facebookPageId: PAGE_A, instagramAccountId: null, accessToken: 'tok' }],
      { graphClient: mockGraphClient() },
    );
    // …but not in store B, and a view-only user cannot connect anywhere.
    await expect(
      connectMetaAccounts(
        managerA,
        storeB,
        [{ platform: 'MESSENGER', externalAccountId: 'page-555', displayName: 'Nope', facebookPageId: 'page-555', instagramAccountId: null, accessToken: 'tok' }],
        { graphClient: mockGraphClient() },
      ),
    ).rejects.toBeInstanceOf(ForbiddenError);
    await expect(
      connectMetaAccounts(
        viewOnlyA,
        storeA,
        [{ platform: 'MESSENGER', externalAccountId: 'page-666', displayName: 'Nope', facebookPageId: 'page-666', instagramAccountId: null, accessToken: 'tok' }],
        { graphClient: mockGraphClient() },
      ),
    ).rejects.toBeInstanceOf(ForbiddenError);

    // A manager of store B cannot manage (test/disconnect) store A's account.
    const account = await prisma.communicationAccount.findFirstOrThrow({ where: { externalAccountId: PAGE_A } });
    await expect(disconnectMetaAccount(managerB, account.id)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(testMetaAccountConnection(managerB, account.id, { graphClient: mockGraphClient() })).rejects.toBeInstanceOf(ForbiddenError);

    // The manager of store A can test it — against the MOCKED Graph API.
    const testResult = await testMetaAccountConnection(managerA, account.id, { graphClient: mockGraphClient() });
    expect(testResult).toEqual({ ok: true, detail: 'Connected as "Verified Page".' });
    const verified = await prisma.communicationAccount.findUniqueOrThrow({ where: { id: account.id } });
    expect(verified.connectionStatus).toBe('CONNECTED');
    expect(verified.lastVerifiedAt).toBeTruthy();
    expect(verified.lastError).toBeNull();
  });

  it('enforces communications.identity.manage in the identity’s account store', async () => {
    const account = await connectPage(storeA, PAGE_A, 'Page A');
    await processMetaWebhookEvents([inboundEvent({ accountId: account.id, pageId: PAGE_A, psid: 'psid-40', mid: 'm-80' })]);
    const identity = await prisma.communicationIdentity.findFirstOrThrow({ where: { externalUserId: 'psid-40' } });
    const customer = await createCustomer('Link Target');

    const managerB = await scopedUser([storeB], ['communications.history.view', 'communications.identity.manage']);
    await expect(linkCommunicationIdentity(managerB, { identityId: identity.id, customerId: customer.id })).rejects.toBeInstanceOf(ForbiddenError);

    const historyOnlyA = await scopedUser([storeA], ['communications.history.view']);
    await expect(linkCommunicationIdentity(historyOnlyA, { identityId: identity.id, customerId: customer.id })).rejects.toBeInstanceOf(ForbiddenError);

    const managerA = await scopedUser([storeA], ['communications.history.view', 'communications.identity.manage']);
    await linkCommunicationIdentity(managerA, { identityId: identity.id, customerId: customer.id });
    expect((await prisma.communicationIdentity.findUniqueOrThrow({ where: { id: identity.id } })).customerId).toBe(customer.id);
  });
});

describe('credential vs webhook health separation', () => {
  it('keeps the account CONNECTED with valid credentials when webhook subscription fails', async () => {
    await connectMetaAccounts(
      admin,
      storeA,
      [
        {
          platform: 'MESSENGER',
          externalAccountId: PAGE_A,
          displayName: 'Page A',
          facebookPageId: PAGE_A,
          instagramAccountId: null,
          accessToken: 'page-token-a',
        },
      ],
      {
        graphClient: mockGraphClient({
          subscribePageWebhooks: async () => {
            throw new Error('Page is not available for subscription');
          },
        }),
      },
    );
    const account = await prisma.communicationAccount.findUniqueOrThrow({
      where: { platform_externalAccountId: { platform: 'MESSENGER', externalAccountId: PAGE_A } },
    });
    // Credential health and webhook health are independent axes.
    expect(account.connectionStatus).toBe('CONNECTED');
    expect(account.tokenStatus).toBe('valid');
    expect(account.webhookStatus).toBe('failed');
    expect(account.webhookLastError).toContain('not available for subscription');

    const readiness = (await listCommunicationAccounts(storeA)).find((row) => row.externalAccountId === PAGE_A);
    expect(readiness?.readiness).toBe('webhook-incomplete');
  });

  it('token test never clears an unresolved webhook failure, and webhook retry touches only webhook health', async () => {
    await connectMetaAccounts(
      admin,
      storeB,
      [
        {
          platform: 'MESSENGER',
          externalAccountId: PAGE_B,
          displayName: 'Page B',
          facebookPageId: PAGE_B,
          instagramAccountId: null,
          accessToken: 'page-token-b',
        },
      ],
      {
        graphClient: mockGraphClient({
          subscribePageWebhooks: async () => {
            throw new Error('subscription refused');
          },
        }),
      },
    );
    const account = await prisma.communicationAccount.findUniqueOrThrow({
      where: { platform_externalAccountId: { platform: 'MESSENGER', externalAccountId: PAGE_B } },
    });
    expect(account.webhookStatus).toBe('failed');

    // A credential test succeeds and must NOT resurrect webhook health.
    const tested = await testMetaAccountConnection(admin, account.id, { graphClient: mockGraphClient() });
    expect(tested.ok).toBe(true);
    expect(tested.detail).toContain('webhook');
    const afterTest = await prisma.communicationAccount.findUniqueOrThrow({ where: { id: account.id } });
    expect(afterTest.tokenStatus).toBe('valid');
    expect(afterTest.webhookStatus).toBe('failed');
    expect(afterTest.webhookLastError).toContain('subscription refused');
    const verifiedAt = afterTest.lastVerifiedAt;

    // The dedicated retry repairs ONLY webhook health.
    const retried = await retryMetaWebhookSubscription(admin, account.id, { graphClient: mockGraphClient() });
    expect(retried.ok).toBe(true);
    const afterRetry = await prisma.communicationAccount.findUniqueOrThrow({ where: { id: account.id } });
    expect(afterRetry.webhookStatus).toBe('ok');
    expect(afterRetry.webhookLastError).toBeNull();
    expect(afterRetry.webhookVerifiedAt).toBeTruthy();
    expect(afterRetry.tokenStatus).toBe('valid');
    expect(afterRetry.lastVerifiedAt?.getTime()).toBe(verifiedAt?.getTime());
  });

  it('refuses to connect when credential encryption is not configured, storing nothing', async () => {
    const original = process.env.COURIER_CREDENTIALS_ENCRYPTION_KEY;
    process.env.COURIER_CREDENTIALS_ENCRYPTION_KEY = 'definitely-not-a-32-byte-key';
    try {
      await expect(
        connectMetaAccounts(
          admin,
          storeA,
          [
            {
              platform: 'MESSENGER',
              externalAccountId: 'page-enc-blocked',
              displayName: 'Blocked Page',
              facebookPageId: 'page-enc-blocked',
              instagramAccountId: null,
              accessToken: 'page-token-x',
            },
          ],
          { graphClient: mockGraphClient() },
        ),
      ).rejects.toThrow(/encryption/i);
      const stored = await prisma.communicationAccount.findUnique({
        where: { platform_externalAccountId: { platform: 'MESSENGER', externalAccountId: 'page-enc-blocked' } },
      });
      expect(stored).toBeNull();
    } finally {
      if (original === undefined) delete process.env.COURIER_CREDENTIALS_ENCRYPTION_KEY;
      else process.env.COURIER_CREDENTIALS_ENCRYPTION_KEY = original;
    }
  });

  it('repairs conversation preview/timestamp when a duplicate webhook event repeats', async () => {
    const account = await connectPage(storeA, PAGE_A, 'Page A');
    const event = inboundEvent({ accountId: account.id, pageId: PAGE_A, psid: 'psid-repair', mid: 'm-repair-1', text: 'First customer message' });
    await processMetaWebhookEvents([event]);
    const conversation = await prisma.communicationConversation.findFirstOrThrow({
      where: { accountId: account.id, identity: { externalUserId: 'psid-repair' } },
    });
    expect(conversation.lastMessagePreview).toContain('First customer message');

    // Simulate an interrupted earlier write: denormalized state is stale.
    await prisma.communicationConversation.update({
      where: { id: conversation.id },
      data: { lastMessagePreview: 'STALE', lastMessageAt: new Date('2020-01-01T00:00:00Z') },
    });

    // The duplicate delivery must repair, not no-op.
    const result = await processMetaWebhookEvents([event]);
    expect(result.duplicates).toBe(1);
    expect(result.stored).toBe(0);
    const repaired = await prisma.communicationConversation.findUniqueOrThrow({ where: { id: conversation.id } });
    expect(repaired.lastMessagePreview).toContain('First customer message');
    expect(repaired.lastMessageAt?.getTime()).toBeGreaterThan(new Date('2021-01-01T00:00:00Z').getTime());
    expect(await prisma.communicationMessage.count({ where: { conversationId: conversation.id } })).toBe(1);
  });
});

/* -------------------------------------------------------------------------- */
/* Manual Facebook Page connection + exact-app webhook verification.          */
/* All Graph interactions are mocked; the COMMAND logic (permission, token   */
/* verification against the configured app, exact Page-ID match, ownership,  */
/* encryption, subscription read-back) is the real production code.          */
/* -------------------------------------------------------------------------- */

const MANUAL_PAGE_ID = '123456789012345';
const MANUAL_IG_ID = '17841400000000099';
const MANUAL_TOKEN = 'manual-page-token-abc123';

function manualGraphClient(overrides: Partial<MetaGraphClient> = {}): MetaGraphClient {
  return mockGraphClient({
    debugToken: async () => ({
      isValid: true,
      appId: process.env.META_APP_ID ?? 'test-app-id',
      type: 'PAGE',
      scopes: ['pages_show_list', 'pages_messaging', 'pages_manage_metadata'],
      expiresAt: null,
      userId: null,
    }),
    fetchPageDetails: async ({ pageId }) => ({
      pageId,
      name: 'Manually Connected Page',
      category: 'Shopping & retail',
      instagramAccountId: MANUAL_IG_ID,
      instagramUsername: 'manual.page',
      businessId: null,
    }),
    ...overrides,
  });
}

function graphError(message: string, code: number): Error {
  const error = new Error(message) as Error & { metaGraphError?: unknown };
  error.metaGraphError = { message, code, subcode: null, errorType: 'OAuthException', fbtraceId: 'trace-1' };
  return error;
}

describe('manual Facebook Page connection', () => {
  it('connects a verified Page plus its linked Instagram account, token encrypted and never returned', async () => {
    const result = await connectMetaPageManually(
      admin,
      storeA,
      { pageId: MANUAL_PAGE_ID, accessToken: MANUAL_TOKEN, connectInstagram: true },
      { graphClient: manualGraphClient() },
    );
    expect(result.displayName).toBe('Manually Connected Page'); // from Meta, not the form
    expect(result.webhookStatus).toBe('ok');
    expect(result.instagramConnected).toBe(true);
    expect(JSON.stringify(result)).not.toContain(MANUAL_TOKEN);

    const messenger = await prisma.communicationAccount.findUniqueOrThrow({
      where: { platform_externalAccountId: { platform: 'MESSENGER', externalAccountId: MANUAL_PAGE_ID } },
    });
    expect(messenger.storeId).toBe(storeA);
    expect(messenger.connectionStatus).toBe('CONNECTED');
    expect(messenger.encryptedAccessToken).toMatch(/^bms-courier:v1:/);
    expect(messenger.encryptedAccessToken).not.toContain(MANUAL_TOKEN);
    expect(messenger.instagramAccountId).toBe(MANUAL_IG_ID);

    const instagram = await prisma.communicationAccount.findUniqueOrThrow({
      where: { platform_externalAccountId: { platform: 'INSTAGRAM', externalAccountId: MANUAL_IG_ID } },
    });
    expect(instagram.facebookPageId).toBe(MANUAL_PAGE_ID);
    expect(instagram.storeId).toBe(storeA);
  });

  it('connects only the Page when Instagram linking is not requested', async () => {
    const result = await connectMetaPageManually(
      admin,
      storeA,
      { pageId: MANUAL_PAGE_ID, accessToken: MANUAL_TOKEN },
      { graphClient: manualGraphClient() },
    );
    expect(result.instagramConnected).toBe(false);
    expect(await prisma.communicationAccount.count({ where: { platform: 'INSTAGRAM' } })).toBe(0);
  });

  it('refuses an expired/invalid token and saves nothing', async () => {
    await expect(
      connectMetaPageManually(admin, storeA, { pageId: MANUAL_PAGE_ID, accessToken: MANUAL_TOKEN }, {
        graphClient: manualGraphClient({
          debugToken: async () => ({ isValid: false, appId: 'test-app-id', type: 'PAGE', scopes: [], expiresAt: null, userId: null }),
        }),
      }),
    ).rejects.toThrowError(ValidationError);
    expect(await prisma.communicationAccount.count()).toBe(0);
  });

  it('refuses a token issued by a DIFFERENT Meta app', async () => {
    await expect(
      connectMetaPageManually(admin, storeA, { pageId: MANUAL_PAGE_ID, accessToken: MANUAL_TOKEN }, {
        graphClient: manualGraphClient({
          debugToken: async () => ({ isValid: true, appId: 'some-other-app', type: 'PAGE', scopes: ['pages_messaging'], expiresAt: null, userId: null }),
        }),
      }),
    ).rejects.toThrow(/different Meta app/);
    expect(await prisma.communicationAccount.count()).toBe(0);
  });

  it('refuses a personal USER token — a Page access token is required', async () => {
    await expect(
      connectMetaPageManually(admin, storeA, { pageId: MANUAL_PAGE_ID, accessToken: MANUAL_TOKEN }, {
        graphClient: manualGraphClient({
          debugToken: async () => ({ isValid: true, appId: 'test-app-id', type: 'USER', scopes: ['pages_messaging'], expiresAt: null, userId: '42' }),
        }),
      }),
    ).rejects.toThrow(/not a Page access token/);
    expect(await prisma.communicationAccount.count()).toBe(0);
  });

  it('refuses a Page token without the pages_messaging permission', async () => {
    await expect(
      connectMetaPageManually(admin, storeA, { pageId: MANUAL_PAGE_ID, accessToken: MANUAL_TOKEN }, {
        graphClient: manualGraphClient({
          debugToken: async () => ({ isValid: true, appId: 'test-app-id', type: 'PAGE', scopes: ['pages_show_list'], expiresAt: null, userId: null }),
        }),
      }),
    ).rejects.toThrow(/pages_messaging/);
    expect(await prisma.communicationAccount.count()).toBe(0);
  });

  it('maps a Graph 190 during verification to an expired-token refusal and saves nothing', async () => {
    await expect(
      connectMetaPageManually(admin, storeA, { pageId: MANUAL_PAGE_ID, accessToken: MANUAL_TOKEN }, {
        graphClient: manualGraphClient({
          debugToken: async () => {
            throw graphError('Invalid OAuth access token.', 190);
          },
        }),
      }),
    ).rejects.toThrow(/expired or invalid/);
    expect(await prisma.communicationAccount.count()).toBe(0);
  });

  it('refuses when Meta returns a different Page ID than the one supplied', async () => {
    await expect(
      connectMetaPageManually(admin, storeA, { pageId: MANUAL_PAGE_ID, accessToken: MANUAL_TOKEN }, {
        graphClient: manualGraphClient({
          fetchPageDetails: async () => ({ pageId: '999999999999999', name: 'Wrong Page', category: null, instagramAccountId: null, instagramUsername: null, businessId: null }),
        }),
      }),
    ).rejects.toThrow(/different Page than the Page ID supplied/);
    expect(await prisma.communicationAccount.count()).toBe(0);
  });

  it('refuses a Page owned by another store (no silent move) but reconnects in its own store', async () => {
    await connectMetaPageManually(admin, storeA, { pageId: MANUAL_PAGE_ID, accessToken: MANUAL_TOKEN }, { graphClient: manualGraphClient() });
    await expect(
      connectMetaPageManually(admin, storeB, { pageId: MANUAL_PAGE_ID, accessToken: 'manual-page-token-other' }, { graphClient: manualGraphClient() }),
    ).rejects.toThrowError(ConflictError);
    // Reconnecting in the owning store refreshes instead of conflicting.
    const again = await connectMetaPageManually(
      admin,
      storeA,
      { pageId: MANUAL_PAGE_ID, accessToken: 'manual-page-token-refreshed' },
      { graphClient: manualGraphClient() },
    );
    expect(again.accountId).toBeTruthy();
    expect(await prisma.communicationAccount.count({ where: { externalAccountId: MANUAL_PAGE_ID } })).toBe(1);
  });

  it('saves the verified credential as CONNECTED even when webhook subscription fails (independent health)', async () => {
    const result = await connectMetaPageManually(
      admin,
      storeA,
      { pageId: MANUAL_PAGE_ID, accessToken: MANUAL_TOKEN },
      {
        graphClient: manualGraphClient({
          subscribePageWebhooks: async () => {
            throw new Error('Page subscription refused by Meta');
          },
        }),
      },
    );
    expect(result.webhookStatus).toBe('failed');
    const account = await prisma.communicationAccount.findUniqueOrThrow({
      where: { platform_externalAccountId: { platform: 'MESSENGER', externalAccountId: MANUAL_PAGE_ID } },
    });
    expect(account.connectionStatus).toBe('CONNECTED');
    expect(account.tokenStatus).toBe('valid');
    expect(account.webhookStatus).toBe('failed');
  });

  it('enforces meta.settings.manage in the target store before any Meta call', async () => {
    const outsider = await scopedUser([storeA], ['communications.history.view']);
    await expect(
      connectMetaPageManually(outsider, storeA, { pageId: MANUAL_PAGE_ID, accessToken: MANUAL_TOKEN }, { graphClient: manualGraphClient() }),
    ).rejects.toThrowError(ForbiddenError);
    expect(await prisma.communicationAccount.count()).toBe(0);
  });

  it('requires the configured Meta app (manual verification is impossible without it)', async () => {
    const appId = process.env.META_APP_ID;
    const appSecret = process.env.META_APP_SECRET;
    delete process.env.META_APP_ID;
    delete process.env.META_APP_SECRET;
    try {
      await expect(
        connectMetaPageManually(admin, storeA, { pageId: MANUAL_PAGE_ID, accessToken: MANUAL_TOKEN }, { graphClient: manualGraphClient() }),
      ).rejects.toThrow(/not configured on this deployment/);
      expect(await prisma.communicationAccount.count()).toBe(0);
    } finally {
      if (appId !== undefined) process.env.META_APP_ID = appId;
      if (appSecret !== undefined) process.env.META_APP_SECRET = appSecret;
    }
  });
});

describe('exact-app webhook verification', () => {
  it('never reports webhook ok for ANOTHER app’s Page subscription, even with every required field', async () => {
    await connectMetaAccounts(
      admin,
      storeA,
      [
        {
          platform: 'MESSENGER',
          externalAccountId: PAGE_A,
          displayName: 'Page A',
          facebookPageId: PAGE_A,
          instagramAccountId: null,
          accessToken: 'page-token-a',
        },
      ],
      {
        graphClient: mockGraphClient({
          fetchPageAppSubscriptions: async () => [
            { appId: 'a-completely-different-app', subscribedFields: ['messages', 'message_echoes', 'message_deliveries', 'message_reads'] },
          ],
        }),
      },
    );
    const account = await prisma.communicationAccount.findUniqueOrThrow({
      where: { platform_externalAccountId: { platform: 'MESSENGER', externalAccountId: PAGE_A } },
    });
    expect(account.webhookStatus).toBe('failed');
    expect(account.webhookLastError).toContain('configured BMS Meta app');
    // Credentials remain valid — webhook health is a separate axis.
    expect(account.connectionStatus).toBe('CONNECTED');
    expect(account.tokenStatus).toBe('valid');
  });

  it('fails Page verification when META_APP_ID is unconfigured instead of falling back to any subscription', async () => {
    const appId = process.env.META_APP_ID;
    delete process.env.META_APP_ID;
    try {
      await connectMetaAccounts(
        admin,
        storeA,
        [
          {
            platform: 'MESSENGER',
            externalAccountId: PAGE_B,
            displayName: 'Page B',
            facebookPageId: PAGE_B,
            instagramAccountId: null,
            accessToken: 'page-token-b',
          },
        ],
        { graphClient: mockGraphClient() },
      );
      const account = await prisma.communicationAccount.findUniqueOrThrow({
        where: { platform_externalAccountId: { platform: 'MESSENGER', externalAccountId: PAGE_B } },
      });
      expect(account.webhookStatus).toBe('failed');
      expect(account.webhookLastError).toContain('META_APP_ID is not configured');
    } finally {
      if (appId !== undefined) process.env.META_APP_ID = appId;
    }
  });
});

/* ------------------------------------------------------------------ */
/* Messenger one-time profile-name lookup + manual retry              */
/* ------------------------------------------------------------------ */

/** Polls until the identity reaches one of the statuses (the webhook hook is fire-and-forget post-commit). */
async function waitForProfileStatus(identityId: string, statuses: string[], timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const row = await prisma.communicationIdentity.findUniqueOrThrow({ where: { id: identityId } });
    if (statuses.includes(row.profileLookupStatus)) return row;
    if (Date.now() > deadline) throw new Error(`timed out waiting for profile status ${statuses.join('|')} (stuck at ${row.profileLookupStatus})`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

function profileError(code: number, message: string) {
  return Object.assign(new Error(message), {
    metaGraphError: { message, code, subcode: null, errorType: 'OAuthException', fbtraceId: 'trace-test' },
  });
}

async function identityOf(accountId: string, externalUserId: string) {
  return prisma.communicationIdentity.findUniqueOrThrow({
    where: { accountId_externalUserId: { accountId, externalUserId } },
  });
}

describe('Messenger one-time automatic profile-name lookup', () => {
  it('fetches exactly once on the first inbound message, combines first+last name, and persists it', async () => {
    const account = await connectPage(storeA, PAGE_A, 'Page A');
    const calls: { psid: string; token: string }[] = [];
    const graph = mockGraphClient({
      fetchMessengerUserProfile: async ({ psid, pageAccessToken }) => {
        calls.push({ psid, token: pageAccessToken });
        return { firstName: 'Ayesha', lastName: 'Rahman', name: 'Ayesha Rahman' };
      },
    });

    await processMetaWebhookEvents([inboundEvent({ accountId: account.id, pageId: PAGE_A, psid: 'psid-77', mid: 'pf-1' })], [], { graphClient: graph });
    const identity = await identityOf(account.id, 'psid-77');
    const settled = await waitForProfileStatus(identity.id, ['SUCCEEDED', 'FAILED']);
    expect(settled.profileLookupStatus).toBe('SUCCEEDED');
    expect(settled.displayName).toBe('Ayesha Rahman');
    expect(settled.username).toBeNull();
    expect(calls).toEqual([{ psid: 'psid-77', token: `page-token-${PAGE_A}` }]);

    // A second inbound message never re-asks Meta.
    await processMetaWebhookEvents([inboundEvent({ accountId: account.id, pageId: PAGE_A, psid: 'psid-77', mid: 'pf-2', text: 'Again' })], [], { graphClient: graph });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(calls).toHaveLength(1);
  });

  it('combines whatever Meta returns (last name only, then full name only) without inventing a username', async () => {
    const account = await connectPage(storeA, PAGE_A, 'Page A');
    const graph = mockGraphClient({
      fetchMessengerUserProfile: async ({ psid }) =>
        psid === 'psid-last'
          ? { firstName: null, lastName: 'Hossain', name: null }
          : { firstName: null, lastName: null, name: 'Shakib Hasan' },
    });
    await processMetaWebhookEvents([inboundEvent({ accountId: account.id, pageId: PAGE_A, psid: 'psid-last', mid: 'pf-last' })], [], { graphClient: graph });
    await waitForProfileStatus((await identityOf(account.id, 'psid-last')).id, ['SUCCEEDED']);
    expect((await identityOf(account.id, 'psid-last')).displayName).toBe('Hossain');

    await processMetaWebhookEvents([inboundEvent({ accountId: account.id, pageId: PAGE_A, psid: 'psid-full', mid: 'pf-full' })], [], { graphClient: graph });
    await waitForProfileStatus((await identityOf(account.id, 'psid-full')).id, ['SUCCEEDED']);
    const fullName = await identityOf(account.id, 'psid-full');
    expect(fullName.displayName).toBe('Shakib Hasan');
    expect(fullName.username).toBeNull();
  });

  it('a Meta refusal never breaks message storage, records a safe failure, and is never auto-retried', async () => {
    const account = await connectPage(storeA, PAGE_A, 'Page A');
    let calls = 0;
    const graph = mockGraphClient({
      fetchMessengerUserProfile: async () => {
        calls += 1;
        throw profileError(2018218, 'No profile available for this user.');
      },
    });
    const summary = await processMetaWebhookEvents(
      [inboundEvent({ accountId: account.id, pageId: PAGE_A, psid: 'psid-refused', mid: 'pf-refused-1' })],
      [],
      { graphClient: graph },
    );
    expect(summary.stored).toBe(1);
    const identity = await identityOf(account.id, 'psid-refused');
    const settled = await waitForProfileStatus(identity.id, ['FAILED']);
    expect(settled.displayName).toBeNull();
    expect(settled.profileLookupError).toContain('2018218');
    // The stored failure note must never contain the Page token.
    expect(settled.profileLookupError).not.toContain('page-token');

    // Later messages do not re-ask Meta; the command's status gate also refuses.
    await processMetaWebhookEvents([inboundEvent({ accountId: account.id, pageId: PAGE_A, psid: 'psid-refused', mid: 'pf-refused-2', text: 'Second' })], [], { graphClient: graph });
    const direct = await maybeFetchMessengerProfileAfterFirstMessage(identity.id, { graphClient: graph });
    expect(direct).toEqual({ claimed: false, outcome: 'skipped' });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(calls).toBe(1);
  });

  it('an empty profile (no Business Asset User Profile Access) is recorded as unavailable, message still stored', async () => {
    const account = await connectPage(storeA, PAGE_A, 'Page A');
    const graph = mockGraphClient({ fetchMessengerUserProfile: async () => ({ firstName: null, lastName: null, name: null }) });
    const summary = await processMetaWebhookEvents(
      [inboundEvent({ accountId: account.id, pageId: PAGE_A, psid: 'psid-empty', mid: 'pf-empty' })],
      [],
      { graphClient: graph },
    );
    expect(summary.stored).toBe(1);
    const settled = await waitForProfileStatus((await identityOf(account.id, 'psid-empty')).id, ['FAILED']);
    expect(settled.displayName).toBeNull();
    expect(settled.profileLookupError).toContain('no public profile name');
  });

  it('a duplicate delivery does not trigger a second lookup', async () => {
    const account = await connectPage(storeA, PAGE_A, 'Page A');
    let calls = 0;
    const graph = mockGraphClient({
      fetchMessengerUserProfile: async () => {
        calls += 1;
        return { firstName: 'Dup', lastName: 'Licata', name: null };
      },
    });
    const event = inboundEvent({ accountId: account.id, pageId: PAGE_A, psid: 'psid-dup', mid: 'pf-dup' });
    await processMetaWebhookEvents([event], [], { graphClient: graph });
    await waitForProfileStatus((await identityOf(account.id, 'psid-dup')).id, ['SUCCEEDED']);
    const duplicate = await processMetaWebhookEvents([event], [], { graphClient: graph });
    expect(duplicate.duplicates).toBe(1);
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(calls).toBe(1);
  });

  it('an opening outbound echo does not trigger a lookup (and later inbound does not either: conversation already has a message)', async () => {
    const account = await connectPage(storeA, PAGE_A, 'Page A');
    let calls = 0;
    const graph = mockGraphClient({
      fetchMessengerUserProfile: async () => {
        calls += 1;
        return { firstName: 'Echo', lastName: null, name: null };
      },
    });
    await processMetaWebhookEvents([echoEvent({ pageId: PAGE_A, psid: 'psid-echo', mid: 'pf-echo-1', text: 'We replied first' })], [], { graphClient: graph });
    await processMetaWebhookEvents([inboundEvent({ accountId: account.id, pageId: PAGE_A, psid: 'psid-echo', mid: 'pf-echo-2', text: 'Thanks!' })], [], { graphClient: graph });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(calls).toBe(0);
    expect((await identityOf(account.id, 'psid-echo')).profileLookupStatus).toBe('NOT_ATTEMPTED');
  });

  it('the automatic command itself gates: existing name, FAILED status, Instagram, WhatsApp, disconnected account', async () => {
    const account = await connectPage(storeA, PAGE_A, 'Page A');
    let calls = 0;
    const graph = mockGraphClient({
      fetchMessengerUserProfile: async () => {
        calls += 1;
        return { firstName: 'Gate', lastName: null, name: null };
      },
    });

    // Existing display name → skipped.
    const named = await prisma.communicationIdentity.create({
      data: { accountId: account.id, externalUserId: 'psid-named', displayName: 'Already Named' },
    });
    expect(await maybeFetchMessengerProfileAfterFirstMessage(named.id, { graphClient: graph })).toEqual({ claimed: false, outcome: 'skipped' });

    // FAILED (manual retry territory) → skipped automatically.
    const failed = await prisma.communicationIdentity.create({
      data: { accountId: account.id, externalUserId: 'psid-failed', profileLookupStatus: 'FAILED' },
    });
    expect(await maybeFetchMessengerProfileAfterFirstMessage(failed.id, { graphClient: graph })).toEqual({ claimed: false, outcome: 'skipped' });

    // Instagram identity → skipped (Messenger only, never Instagram/WhatsApp).
    const igAccount = await connectPage(storeA, IG_A, 'IG Page', 'INSTAGRAM');
    const igIdentity = await prisma.communicationIdentity.create({
      data: { accountId: igAccount.id, externalUserId: 'igsid-1' },
    });
    expect(await maybeFetchMessengerProfileAfterFirstMessage(igIdentity.id, { graphClient: graph })).toEqual({ claimed: false, outcome: 'skipped' });

    // Disconnected Messenger account → skipped.
    await disconnectMetaAccount(admin, account.id);
    const afterDisconnect = await prisma.communicationIdentity.create({
      data: { accountId: account.id, externalUserId: 'psid-late' },
    });
    expect(await maybeFetchMessengerProfileAfterFirstMessage(afterDisconnect.id, { graphClient: graph })).toEqual({ claimed: false, outcome: 'skipped' });
    expect(calls).toBe(0);
  });

  it('concurrent first deliveries claim atomically — exactly one Graph call', async () => {
    const account = await connectPage(storeA, PAGE_A, 'Page A');
    const identity = await prisma.communicationIdentity.create({
      data: { accountId: account.id, externalUserId: 'psid-race' },
    });
    let calls = 0;
    let release!: (profile: { firstName: string | null; lastName: string | null; name: string | null }) => void;
    const gate = new Promise<{ firstName: string | null; lastName: string | null; name: string | null }>((resolve) => {
      release = resolve;
    });
    const graph = mockGraphClient({
      fetchMessengerUserProfile: async () => {
        calls += 1;
        return gate;
      },
    });
    const attempts = [
      maybeFetchMessengerProfileAfterFirstMessage(identity.id, { graphClient: graph }),
      maybeFetchMessengerProfileAfterFirstMessage(identity.id, { graphClient: graph }),
      maybeFetchMessengerProfileAfterFirstMessage(identity.id, { graphClient: graph }),
    ];
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(calls).toBe(1);
    release({ firstName: 'Race', lastName: 'Winner', name: null });
    const results = await Promise.all(attempts);
    expect(results.filter((r) => r.claimed)).toHaveLength(1);
    expect((await identityOf(account.id, 'psid-race')).displayName).toBe('Race Winner');
  });
});

describe('Messenger profile manual retry (server-enforced)', () => {
  async function failedLookupSetup(psid: string) {
    const account = await connectPage(storeA, PAGE_A, 'Page A');
    const refusing = mockGraphClient({
      fetchMessengerUserProfile: async () => {
        throw profileError(190, 'Invalid OAuth access token.');
      },
    });
    await processMetaWebhookEvents([inboundEvent({ accountId: account.id, pageId: PAGE_A, psid, mid: `pf-${psid}` })], [], { graphClient: refusing });
    const identity = await identityOf(account.id, psid);
    await waitForProfileStatus(identity.id, ['FAILED']);
    const conversation = await prisma.communicationConversation.findFirstOrThrow({ where: { identityId: identity.id } });
    return { account, identity, conversation };
  }

  it('retries after a failed automatic attempt and persists the name', async () => {
    const { conversation } = await failedLookupSetup('psid-retry-ok');
    const graph = mockGraphClient({
      fetchMessengerUserProfile: async () => ({ firstName: 'Recovered', lastName: 'Name', name: null }),
    });
    const result = await retryMessengerProfileLookup(admin, conversation.id, { graphClient: graph });
    expect(result).toEqual({ outcome: 'updated', displayName: 'Recovered Name' });
    const identity = await prisma.communicationIdentity.findUniqueOrThrow({ where: { id: conversation.identityId } });
    expect(identity.displayName).toBe('Recovered Name');
    expect(identity.profileLookupStatus).toBe('SUCCEEDED');
    expect(identity.profileLookupError).toBeNull();
  });

  it('reports already-present without calling Meta when the name exists', async () => {
    const { account, conversation } = await failedLookupSetup('psid-retry-present');
    await prisma.communicationIdentity.update({ where: { id: conversation.identityId }, data: { displayName: 'Present Name' } });
    let calls = 0;
    const graph = mockGraphClient({
      fetchMessengerUserProfile: async () => {
        calls += 1;
        return { firstName: 'Other', lastName: null, name: null };
      },
    });
    const result = await retryMessengerProfileLookup(admin, conversation.id, { graphClient: graph });
    expect(result).toEqual({ outcome: 'already-present', displayName: 'Present Name' });
    expect(calls).toBe(0);
    expect(account.id).toBeTruthy();
  });

  it('rejects a user without communications.history.view in the account store (cross-store included)', async () => {
    const { conversation } = await failedLookupSetup('psid-retry-authz');
    const graph = mockGraphClient();
    const otherStoreViewer = await scopedUser([storeB], ['communications.history.view']);
    await expect(retryMessengerProfileLookup(otherStoreViewer, conversation.id, { graphClient: graph })).rejects.toBeInstanceOf(ForbiddenError);
    const noPermission = await scopedUser([storeA], []);
    await expect(retryMessengerProfileLookup(noPermission, conversation.id, { graphClient: graph })).rejects.toBeInstanceOf(ForbiddenError);
    // A store-A viewer IS allowed through the authorization gate (fails later only if the lookup itself fails).
    const storeAViewer = await scopedUser([storeA], ['communications.history.view']);
    const okGraph = mockGraphClient({ fetchMessengerUserProfile: async () => ({ firstName: 'Allowed', lastName: null, name: null }) });
    await expect(retryMessengerProfileLookup(storeAViewer, conversation.id, { graphClient: okGraph })).resolves.toMatchObject({ outcome: 'updated' });
  });

  it('rejects non-Messenger conversations, disconnected accounts, and unusable credentials', async () => {
    const { account, conversation } = await failedLookupSetup('psid-retry-gates');
    // Disconnected account → instruct reconnect (server-side, before any claim).
    await disconnectMetaAccount(admin, account.id);
    await expect(retryMessengerProfileLookup(admin, conversation.id, { graphClient: mockGraphClient() })).rejects.toMatchObject({
      code: 'VALIDATION',
    });
    // Reconnect + wipe the stored token → still refused with a clear message.
    await connectMetaAccounts(
      admin,
      storeA,
      [
        {
          platform: 'MESSENGER',
          externalAccountId: PAGE_A,
          displayName: 'Page A',
          facebookPageId: PAGE_A,
          instagramAccountId: null,
          accessToken: 'page-token-x',
        },
      ],
      { graphClient: mockGraphClient() },
    );
    await prisma.communicationAccount.update({ where: { id: account.id }, data: { encryptedAccessToken: null } });
    await expect(retryMessengerProfileLookup(admin, conversation.id, { graphClient: mockGraphClient() })).rejects.toThrow(/no usable stored credentials/);
  });

  it('two simultaneous retries produce exactly one Graph call; the loser is told it is in progress', async () => {
    const { conversation } = await failedLookupSetup('psid-retry-race');
    let calls = 0;
    let release!: (profile: { firstName: string | null; lastName: string | null; name: string | null }) => void;
    const gate = new Promise<{ firstName: string | null; lastName: string | null; name: string | null }>((resolve) => {
      release = resolve;
    });
    const graph = mockGraphClient({
      fetchMessengerUserProfile: async () => {
        calls += 1;
        return gate;
      },
    });
    const attempts = [
      retryMessengerProfileLookup(admin, conversation.id, { graphClient: graph }),
      retryMessengerProfileLookup(admin, conversation.id, { graphClient: graph }),
    ];
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(calls).toBe(1);
    release({ firstName: 'Single', lastName: 'Fetch', name: null });
    const results = await Promise.all(attempts);
    const outcomes = results.map((r) => r.outcome).sort();
    expect(outcomes).toEqual(['in-progress', 'updated']);
  });

  it('a stale IN_PROGRESS claim (crash between claim and fetch) can be reclaimed manually', async () => {
    const { identity, conversation } = await failedLookupSetup('psid-retry-stale');
    await prisma.communicationIdentity.update({
      where: { id: identity.id },
      data: { profileLookupStatus: 'IN_PROGRESS', profileLookupAttemptedAt: new Date(Date.now() - 5 * 60_000) },
    });
    const graph = mockGraphClient({ fetchMessengerUserProfile: async () => ({ firstName: 'Stale', lastName: 'Recovered', name: null }) });
    await expect(retryMessengerProfileLookup(admin, conversation.id, { graphClient: graph })).resolves.toEqual({
      outcome: 'updated',
      displayName: 'Stale Recovered',
    });
  });
});

/* ------------------------------------------------------------------ */
/* Business ID auto-discovery + settings removal                      */
/* ------------------------------------------------------------------ */

describe('Meta Business ID discovery at connection', () => {
  it('persists the discovered Business ID from the OAuth-style selection', async () => {
    await connectMetaAccounts(
      admin,
      storeA,
      [
        {
          platform: 'MESSENGER',
          externalAccountId: PAGE_A,
          displayName: 'Page A',
          facebookPageId: PAGE_A,
          instagramAccountId: null,
          accessToken: 'page-token-a',
          businessId: '1029384756',
        },
      ],
      { graphClient: mockGraphClient() },
    );
    const account = await prisma.communicationAccount.findUniqueOrThrow({
      where: { platform_externalAccountId: { platform: 'MESSENGER', externalAccountId: PAGE_A } },
    });
    expect(account.metaBusinessId).toBe('1029384756');
  });

  it('a reconnect that returns no Business ID never erases the saved/manual one', async () => {
    const account = await connectPage(storeA, PAGE_A, 'Page A');
    await prisma.communicationAccount.update({ where: { id: account.id }, data: { metaBusinessId: '555444333' } });
    // Reconnect where Meta did not return the expansion (businessId null).
    await connectMetaAccounts(
      admin,
      storeA,
      [
        {
          platform: 'MESSENGER',
          externalAccountId: PAGE_A,
          displayName: 'Page A',
          facebookPageId: PAGE_A,
          instagramAccountId: null,
          accessToken: 'page-token-a2',
          businessId: null,
        },
      ],
      { graphClient: mockGraphClient() },
    );
    expect((await prisma.communicationAccount.findUniqueOrThrow({ where: { id: account.id } })).metaBusinessId).toBe('555444333');
    // A later reconnect WITH a discovered ID updates it.
    await connectMetaAccounts(
      admin,
      storeA,
      [
        {
          platform: 'MESSENGER',
          externalAccountId: PAGE_A,
          displayName: 'Page A',
          facebookPageId: PAGE_A,
          instagramAccountId: null,
          accessToken: 'page-token-a3',
          businessId: '1029384756',
        },
      ],
      { graphClient: mockGraphClient() },
    );
    expect((await prisma.communicationAccount.findUniqueOrThrow({ where: { id: account.id } })).metaBusinessId).toBe('1029384756');
  });

  it('persists the Business ID discovered during a manual Page connection (fetchPageDetails)', async () => {
    const result = await connectMetaPageManually(
      admin,
      storeA,
      { pageId: '123456789012345', accessToken: 'manual-page-token' },
      {
        graphClient: manualGraphClient({
          fetchPageDetails: async ({ pageId }) => ({
            pageId,
            name: 'Manually Connected Page',
            category: 'Shopping & retail',
            instagramAccountId: null,
            instagramUsername: null,
            businessId: '9988776655',
          }),
        }),
      },
    );
    expect(result.accountId).toBeTruthy();
    const account = await prisma.communicationAccount.findUniqueOrThrow({ where: { id: result.accountId } });
    expect(account.metaBusinessId).toBe('9988776655');
  });
});

describe('removing a disconnected account from Meta settings (archive, never delete)', () => {
  it('refuses to remove a connected account', async () => {
    const account = await connectPage(storeA, PAGE_A, 'Page A');
    await expect(removeMetaAccountFromSettings(admin, account.id)).rejects.toBeInstanceOf(ConflictError);
    expect((await prisma.communicationAccount.findUniqueOrThrow({ where: { id: account.id } })).removedAt).toBeNull();
  });

  it('removes a disconnected account from the settings list while preserving every captured record and history view', async () => {
    const account = await connectPage(storeA, PAGE_A, 'Page A');
    await processMetaWebhookEvents([inboundEvent({ accountId: account.id, pageId: PAGE_A, psid: 'psid-keep', mid: 'rm-1', text: 'Keep me' })]);
    const identity = await identityOf(account.id, 'psid-keep');
    const customer = await createCustomer('History Customer');
    await linkCommunicationIdentity(admin, { identityId: identity.id, customerId: customer.id });

    await disconnectMetaAccount(admin, account.id);
    await removeMetaAccountFromSettings(admin, account.id);

    const archived = await prisma.communicationAccount.findUniqueOrThrow({ where: { id: account.id } });
    expect(archived.removedAt).not.toBeNull();
    // Gone from the settings screen…
    expect((await listCommunicationAccounts(storeA)).map((a) => a.id)).not.toContain(account.id);
    // …but nothing was deleted: account, identity, conversation, message, link all intact.
    expect(await prisma.communicationIdentity.count({ where: { accountId: account.id } })).toBe(1);
    expect(await prisma.communicationConversation.count({ where: { accountId: account.id } })).toBe(1);
    expect(await prisma.communicationMessage.count()).toBeGreaterThanOrEqual(1);
    expect((await prisma.communicationIdentity.findUniqueOrThrow({ where: { id: identity.id } })).customerId).toBe(customer.id);
    // Customer communication history still shows the conversation.
    const history = await customerCommunicationHistory(admin, customer.id);
    expect(history.conversations).toHaveLength(1);
    expect(history.conversations[0]!.messages[0]!.text).toBe('Keep me');
    // Removing again is an idempotent no-op.
    await expect(removeMetaAccountFromSettings(admin, account.id)).resolves.toBeUndefined();
  });

  it('rejects removal by a manager of another store (server-side store comes from the account record)', async () => {
    const account = await connectPage(storeA, PAGE_A, 'Page A');
    await disconnectMetaAccount(admin, account.id);
    const otherStoreManager = await scopedUser([storeB], ['meta.settings.manage']);
    await expect(removeMetaAccountFromSettings(otherStoreManager, account.id)).rejects.toBeInstanceOf(ForbiddenError);
    expect((await prisma.communicationAccount.findUniqueOrThrow({ where: { id: account.id } })).removedAt).toBeNull();
  });

  it('reconnecting the same Page restores the SAME record (no duplicate) and clears the removal marker', async () => {
    const account = await connectPage(storeA, PAGE_A, 'Page A');
    await processMetaWebhookEvents([inboundEvent({ accountId: account.id, pageId: PAGE_A, psid: 'psid-back', mid: 'rm-back-1' })]);
    await disconnectMetaAccount(admin, account.id);
    await removeMetaAccountFromSettings(admin, account.id);
    expect((await listCommunicationAccounts(storeA))).toHaveLength(0);

    await connectMetaAccounts(
      admin,
      storeA,
      [
        {
          platform: 'MESSENGER',
          externalAccountId: PAGE_A,
          displayName: 'Page A',
          facebookPageId: PAGE_A,
          instagramAccountId: null,
          accessToken: 'page-token-back',
        },
      ],
      { graphClient: mockGraphClient() },
    );
    const restored = await prisma.communicationAccount.findUniqueOrThrow({
      where: { platform_externalAccountId: { platform: 'MESSENGER', externalAccountId: PAGE_A } },
    });
    expect(restored.id).toBe(account.id);
    expect(restored.removedAt).toBeNull();
    expect(restored.connectionStatus).toBe('CONNECTED');
    expect(await prisma.communicationAccount.count({ where: { platform: 'MESSENGER', externalAccountId: PAGE_A } })).toBe(1);
    expect((await listCommunicationAccounts(storeA)).map((a) => a.id)).toContain(account.id);
    // History survived the whole remove/reconnect round-trip.
    expect(await prisma.communicationMessage.count({ where: { conversation: { accountId: account.id } } })).toBe(1);
  });

  it('removal does not bypass cross-store ownership rules (ownership preserved until the normal rules allow a move)', async () => {
    const account = await connectPage(storeA, PAGE_A, 'Page A');
    await processMetaWebhookEvents([inboundEvent({ accountId: account.id, pageId: PAGE_A, psid: 'psid-xstore', mid: 'rm-x-1' })]);
    await disconnectMetaAccount(admin, account.id);
    await removeMetaAccountFromSettings(admin, account.id);
    // Store B cannot grab a Page that has captured history, removed or not.
    await expect(
      connectMetaAccounts(
        admin,
        storeB,
        [
          {
            platform: 'MESSENGER',
            externalAccountId: PAGE_A,
            displayName: 'Page A',
            facebookPageId: PAGE_A,
            instagramAccountId: null,
            accessToken: 'page-token-steal',
          },
        ],
        { graphClient: mockGraphClient() },
      ),
    ).rejects.toBeInstanceOf(ConflictError);
    expect((await prisma.communicationAccount.findUniqueOrThrow({ where: { id: account.id } })).storeId).toBe(storeA);
  });

  it('WhatsApp parity: a disconnected WhatsApp number can be removed from settings the same way', async () => {
    const whatsapp = await prisma.communicationAccount.create({
      data: {
        storeId: storeA,
        platform: 'WHATSAPP',
        externalAccountId: '109876543210987',
        displayName: 'Store WhatsApp',
        wabaId: 'waba-1',
        phoneNumberId: '109876543210987',
        connectionStatus: 'CONNECTED',
      },
    });
    await expect(removeMetaAccountFromSettings(admin, whatsapp.id)).rejects.toBeInstanceOf(ConflictError);
    await disconnectMetaAccount(admin, whatsapp.id);
    await removeMetaAccountFromSettings(admin, whatsapp.id);
    expect((await prisma.communicationAccount.findUniqueOrThrow({ where: { id: whatsapp.id } })).removedAt).not.toBeNull();
    expect((await listCommunicationAccounts(storeA)).map((a) => a.id)).not.toContain(whatsapp.id);
  });
});
