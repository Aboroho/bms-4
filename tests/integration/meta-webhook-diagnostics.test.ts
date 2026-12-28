import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { createHmac } from 'node:crypto';
import { createTestClient } from './setup';
import { createStore, createUserContext, resetDatabase } from '../helpers/factories';
import type { SessionUser } from '@/lib/auth/session';
import { connectWhatsAppAccount } from '@/features/communications/application/commands/whatsapp-account';
import type { MetaGraphClient } from '@/features/communications/infrastructure/meta-graph';
import { GET as webhookGet, POST as webhookPost } from '@/app/api/webhooks/meta/messaging/route';

/*
 * Webhook POST diagnostics against the real database + real route handler
 * (Meta Graph is mocked; signatures are real HMACs). Proves the settings
 * page can distinguish: Meta sent nothing, signature rejected (wrong
 * META_APP_SECRET), payload referenced an unconnected phone number, and
 * persistence failed (5xx so Meta retries). The GET handshake record and
 * the POST delivery record are independent facts and must never overwrite
 * each other.
 */

vi.mock('@/features/communications/application/workflows/process-meta-webhook', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    processMetaWebhookEvents: vi.fn(actual.processMetaWebhookEvents as (...args: unknown[]) => Promise<unknown>),
  };
});
import { processMetaWebhookEvents } from '@/features/communications/application/workflows/process-meta-webhook';

let prisma: PrismaClient;
let admin: SessionUser;
let storeA: string;

const WA_PHONE_ID = '109876543210987';
const WABA_ID = '1029384756102938';
const CUSTOMER_WA_ID = '8801700000000';

function mockGraphClient(): MetaGraphClient {
  return {
    exchangeCodeForToken: async () => ({ accessToken: 'mock-user-token', expiresIn: 3600 }),
    fetchPageCandidates: async () => ({ candidates: [], truncated: false, pagesWithoutToken: 0 }),
    fetchPageDetails: async ({ pageId }) => ({ pageId, name: 'Mock Page', category: null, instagramAccountId: null, instagramUsername: null, businessId: null }),
    debugToken: async () => ({ isValid: true, appId: 'test-app-id', type: 'PAGE', scopes: ['pages_messaging'], expiresAt: null, userId: null }),
    subscribePageWebhooks: async () => undefined,
    fetchPageAppSubscriptions: async () => [{ appId: 'test-app-id', subscribedFields: ['messages', 'message_echoes', 'message_deliveries', 'message_reads'] }],
    testConnection: async () => ({ name: 'Verified' }),
    fetchMessengerUserProfile: async () => ({ firstName: null, lastName: null, name: null }),
    resolveConversationId: async () => ({ conversationId: null, metaInboxSelectedItemId: null, error: null }),
    fetchConversationMessages: async () => ({ messages: [], beforeCursor: null, afterCursor: null }),
    verifyWhatsAppNumber: async () => ({ displayPhoneNumber: '+8801700000000', verifiedName: 'Store' }),
    subscribeWabaWebhooks: async () => undefined,
    fetchWhatsAppPhoneNumbers: async () => ({
      numbers: [{ id: WA_PHONE_ID, displayPhoneNumber: '+8801700000000', verifiedName: 'Store' }],
      truncated: false,
    }),
    fetchWabaAppSubscriptions: async () => [{ appId: 'test-app-id' }],
  };
}

const sign = (body: string, secret = 'test-app-secret') =>
  `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;

function whatsAppPayload(phoneNumberId: string, messageId = 'wamid.in1'): string {
  return JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [
      {
        id: WABA_ID,
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: { display_phone_number: '8801700000000', phone_number_id: phoneNumberId },
              contacts: [{ profile: { name: 'Test Customer' }, wa_id: CUSTOMER_WA_ID }],
              messages: [
                { from: CUSTOMER_WA_ID, id: messageId, timestamp: '1735000000', type: 'text', text: { body: 'Hello shop' } },
              ],
            },
          },
        ],
      },
    ],
  });
}

function whatsAppStatusPayload(phoneNumberId: string): string {
  return JSON.stringify({
    object: 'whatsapp_business_account',
    entry: [
      {
        id: WABA_ID,
        changes: [
          {
            field: 'messages',
            value: {
              messaging_product: 'whatsapp',
              metadata: { display_phone_number: '8801700000000', phone_number_id: phoneNumberId },
              statuses: [{ id: 'wamid.out1', status: 'delivered', timestamp: '1735000060', recipient_id: CUSTOMER_WA_ID }],
            },
          },
        ],
      },
    ],
  });
}

async function lastDelivery(): Promise<Record<string, unknown> | null> {
  const row = await prisma.appSetting.findUnique({ where: { key: 'meta.messaging.webhook.lastDelivery' } });
  return (row?.value as Record<string, unknown> | null) ?? null;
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
  vi.mocked(processMetaWebhookEvents).mockClear();
  await resetDatabase(prisma);
  admin = (await createUserContext(prisma, { isSuperAdmin: true })) as SessionUser;
  storeA = (await createStore(prisma, 'Store A')).id;
  await connectWhatsAppAccount(
    admin,
    storeA,
    { wabaId: WABA_ID, phoneNumberId: WA_PHONE_ID, displayName: 'Store WA', accessToken: 'wa-system-token-123' },
    { graphClient: mockGraphClient() },
  );
});

describe('webhook POST delivery diagnostics', () => {
  it('records a correctly signed WhatsApp delivery: signature valid, phone matched, persisted', async () => {
    const body = whatsAppPayload(WA_PHONE_ID);
    const response = await webhookPost(
      new Request('http://localhost/api/webhooks/meta/messaging', {
        method: 'POST',
        body,
        headers: { 'x-hub-signature-256': sign(body) },
      }),
    );
    expect(response.status).toBe(200);
    const message = await prisma.communicationMessage.findFirstOrThrow({ where: { externalMessageId: 'wamid.in1' } });
    expect(message.direction).toBe('INBOUND');
    const conversation = await prisma.communicationConversation.findUniqueOrThrow({ where: { id: message.conversationId } });
    const account = await prisma.communicationAccount.findUniqueOrThrow({ where: { id: conversation.accountId } });
    expect(account.storeId).toBe(storeA); // store resolved from the connected number, never the payload

    const diagnostics = await lastDelivery();
    expect(diagnostics).toMatchObject({
      object: 'whatsapp_business_account',
      stage: 'processing',
      signatureValid: true,
      phoneNumberMatched: true,
      incoming: 1,
      stored: 1,
      persistence: 'ok',
    });
    expect(typeof diagnostics?.at).toBe('string');
    // Diagnostics never carry message contents or credentials.
    expect(JSON.stringify(diagnostics)).not.toContain('Hello shop');
    expect(JSON.stringify(diagnostics)).not.toContain('wa-system-token-123');
  });

  it('records signature rejection (the wrong-META_APP_SECRET symptom) and stores nothing', async () => {
    const body = whatsAppPayload(WA_PHONE_ID);
    const response = await webhookPost(
      new Request('http://localhost/api/webhooks/meta/messaging', {
        method: 'POST',
        body,
        headers: { 'x-hub-signature-256': sign(body, 'the-wrong-secret') },
      }),
    );
    expect(response.status).toBe(401);
    expect(await prisma.communicationMessage.count()).toBe(0);
    const diagnostics = await lastDelivery();
    expect(diagnostics).toMatchObject({ stage: 'signature', signatureValid: false, persistence: 'not-attempted' });
  });

  it('reports an unconnected phone number id honestly: accepted, nothing stored, match=false', async () => {
    const body = whatsAppPayload('109999999999999');
    const response = await webhookPost(
      new Request('http://localhost/api/webhooks/meta/messaging', {
        method: 'POST',
        body,
        headers: { 'x-hub-signature-256': sign(body) },
      }),
    );
    expect(response.status).toBe(200);
    expect(await prisma.communicationMessage.count()).toBe(0);
    const diagnostics = await lastDelivery();
    expect(diagnostics).toMatchObject({
      object: 'whatsapp_business_account',
      signatureValid: true,
      phoneNumberMatched: false,
      unknownAccounts: 1,
      persistence: 'ok',
    });
  });

  it('records status-only deliveries (delivered receipts) with the phone matched', async () => {
    const body = whatsAppStatusPayload(WA_PHONE_ID);
    const response = await webhookPost(
      new Request('http://localhost/api/webhooks/meta/messaging', {
        method: 'POST',
        body,
        headers: { 'x-hub-signature-256': sign(body) },
      }),
    );
    expect(response.status).toBe(200);
    const diagnostics = await lastDelivery();
    expect(diagnostics).toMatchObject({ signatureValid: true, phoneNumberMatched: true, statuses: 1, persistence: 'ok' });
  });

  it('returns 500 (so Meta retries) and records persistence=failed when processing throws', async () => {
    vi.mocked(processMetaWebhookEvents).mockRejectedValueOnce(new Error('database connection lost'));
    const body = whatsAppPayload(WA_PHONE_ID);
    const response = await webhookPost(
      new Request('http://localhost/api/webhooks/meta/messaging', {
        method: 'POST',
        body,
        headers: { 'x-hub-signature-256': sign(body) },
      }),
    );
    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({ accepted: false, reason: 'PERSISTENCE_FAILED' });
    const diagnostics = await lastDelivery();
    expect(diagnostics).toMatchObject({ signatureValid: true, persistence: 'failed' });
    expect(String(diagnostics?.error)).toContain('database connection lost');
  });

  it('keeps the GET handshake record separate from POST delivery diagnostics', async () => {
    const body = whatsAppPayload(WA_PHONE_ID);
    await webhookPost(
      new Request('http://localhost/api/webhooks/meta/messaging', {
        method: 'POST',
        body,
        headers: { 'x-hub-signature-256': sign(body) },
      }),
    );
    const before = await lastDelivery();

    const handshake = await webhookGet(
      new Request('http://localhost/api/webhooks/meta/messaging?hub.mode=subscribe&hub.verify_token=test-verify-token&hub.challenge=42'),
    );
    expect(handshake.status).toBe(200);

    // The handshake is recorded under its own key...
    const verified = await prisma.appSetting.findUnique({ where: { key: 'meta.messaging.webhook.verifiedAt' } });
    expect(verified?.value).toBeTruthy();
    // ...and does not masquerade as (or overwrite) a POST delivery record.
    const after = await lastDelivery();
    expect(after).toEqual(before);
  });
});
