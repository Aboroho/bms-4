import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@prisma/client';

import { createTestClient } from './setup';
import { createCategory, createStore, createUserContext, resetDatabase, stockIn, unique } from '../helpers/factories';
import { createProduct } from '@/features/catalogue/server';
import { POST } from '@/app/api/mcp/route';
import { signActorAssertion } from '@/features/agent/server';
import type { SessionUser } from '@/lib/auth/session';
import type { CreateProductInput } from '@/features/catalogue/shared';

/**
 * MCP endpoint, through the real Next route handler and the real
 * Streamable HTTP transport — no mocks anywhere in the approval chain.
 *
 * Covers: service-credential auth, the 15-tool catalogue, envelope shape,
 * no cost/price leakage, the full proposal workflow (search -> prepare ->
 * pending -> human approves with a signed assertion -> applied), forged /
 * expired / replayed assertions, agent self-approval refusal, invalid
 * proposals, rate limiting, and regional demand without PII.
 */

vi.mock('next/cache', async (importOriginal) => {
  const original = await importOriginal<typeof import('next/cache')>();
  return { ...original, revalidatePath: () => undefined, revalidateTag: () => undefined };
});

const AGENT_KEY = 'test-agent-service-key';
const ASSERTION_SECRET = 'test-assertion-secret-for-mcp';

let prisma: PrismaClient;
let admin: SessionUser;
let agentUser: SessionUser;
let agentUserLimited: SessionUser;
let approver: SessionUser;
let storeId: string;
let productId: string;
let productTitle: string;

beforeAll(() => {
  prisma = createTestClient();
});

afterAll(async () => {
  await prisma.$disconnect();
});

beforeEach(async () => {
  await resetDatabase(prisma);
  admin = await createUserContext(prisma, { isSuperAdmin: true });
  storeId = (await createStore(prisma, undefined, { defaultDeliveryCharge: '60.00' })).id;

  const agentPermissions = [
    'products.view',
    'products.content.edit',
    'products.media.manage',
    'approvals.view',
    'reports.sales.view',
  ];
  agentUser = await createUserContext(prisma, { permissions: agentPermissions, storeIds: [storeId] });
  agentUserLimited = await createUserContext(prisma, { permissions: agentPermissions, storeIds: [storeId] });
  approver = await createUserContext(prisma, {
    globalPermissions: ['products.view', 'products.content.edit', 'products.media.manage', 'approvals.view', 'approvals.approve'],
  });

  process.env.BMS_AGENT_API_KEY = AGENT_KEY;
  delete process.env.BMS_AGENT_API_KEY_PREVIOUS;
  process.env.BMS_AGENT_ASSERTION_SECRET = ASSERTION_SECRET;
  process.env.BMS_AGENT_USER_ID = agentUser.id;
  process.env.BMS_MCP_RATE_LIMIT_PER_MINUTE = '600';

  const category = await createCategory(prisma);
  productTitle = unique('McpProduct');
  const input = {
    title: productTitle,
    baseSku: unique('MCPSKU').toUpperCase(),
    productType: 'REGULAR',
    brandId: null,
    baseCost: '777.00',
    description: 'Original copy',
    sellingPrice: '1000.00',
    discountPrice: null,
    lowStockThreshold: null,
    isFeatured: false,
    primaryImage: null,
    images: [],
    seoTitle: null,
    seoDescription: null,
    attributeIds: [],
    variants: [],
    categoryId: category.id,
  } as unknown as CreateProductInput;
  const created = await createProduct(admin, input);
  productId = created.id;
  const stockItem = await prisma.stockItem.findFirstOrThrow({ where: { productId } });
  await stockIn(prisma, { storeId, stockItemId: stockItem.id, quantity: 25, actorName: admin.name });
});

type RpcResult = {
  status: number;
  body: Record<string, unknown>;
};

async function rpc(
  method: string,
  params: Record<string, unknown>,
  headers: Record<string, string> = {},
): Promise<RpcResult> {
  const request = new Request('http://bms.test/api/mcp', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      authorization: `Bearer ${AGENT_KEY}`,
      ...headers,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  const response = await POST(request);
  const text = await response.text();
  let body: Record<string, unknown> = {};
  try {
    body = JSON.parse(text) as Record<string, unknown>;
  } catch {
    body = { unparsable: text.slice(0, 200) };
  }
  return { status: response.status, body };
}

function toolEnvelope(body: Record<string, unknown>) {
  const result = body.result as { structuredContent?: Record<string, unknown>; isError?: boolean } | undefined;
  return result;
}

async function callTool(name: string, args: Record<string, unknown>, headers: Record<string, string> = {}) {
  const { status, body } = await rpc('tools/call', { name, arguments: args }, headers);
  return { status, body, envelope: toolEnvelope(body) };
}

function assertionFor(userId: string, secret = ASSERTION_SECRET, nowSec?: number) {
  return signActorAssertion({ sub: '99887766', bmsUserId: userId }, secret, { nowSec });
}

describe('MCP authentication', () => {
  it('rejects missing and wrong service credentials with a stable envelope', async () => {
    const noAuth = await rpc('tools/list', {}, { authorization: '' });
    expect(noAuth.status).toBe(401);
    expect((noAuth.body.error as { code: string }).code).toBe('UNAUTHENTICATED');

    const wrong = await rpc('tools/list', {}, { authorization: 'Bearer nope' });
    expect(wrong.status).toBe(401);
    expect((wrong.body.error as { code: string }).code).toBe('UNAUTHENTICATED');
  });

  it('lists exactly the 15 narrow tools', async () => {
    const { status, body } = await rpc('tools/list', {});
    expect(status).toBe(200);
    const tools = (body.result as { tools: Array<{ name: string }> }).tools.map((t) => t.name).sort();
    expect(tools).toEqual(
      [
        'approve_pending_change',
        'get_marketing_recommendations',
        'get_pending_approval',
        'get_product',
        'get_product_sales',
        'get_purchase_recommendations',
        'get_rack_location',
        'get_regional_product_demand',
        'get_sales_summary',
        'get_stock',
        'prepare_product_content_update',
        'prepare_product_media_update',
        'reject_pending_change',
        'search_product_images',
        'search_products',
      ].sort(),
    );
  });

  it('rate-limits per actor with a 429 RATE_LIMITED envelope', async () => {
    process.env.BMS_AGENT_USER_ID = agentUserLimited.id;
    process.env.BMS_MCP_RATE_LIMIT_PER_MINUTE = '3';
    for (let i = 0; i < 3; i += 1) {
      const res = await rpc('tools/list', {});
      expect(res.status).toBe(200);
    }
    const limited = await rpc('tools/list', {});
    expect(limited.status).toBe(429);
    expect((limited.body.error as { code: string }).code).toBe('RATE_LIMITED');
  });
});

describe('MCP read tools', () => {
  it('searches products and never leaks price or cost fields', async () => {
    const search = await callTool('search_products', { query: productTitle });
    expect(search.envelope?.structuredContent?.success).toBe(true);
    const data = search.envelope?.structuredContent?.data as { products: Array<Record<string, unknown>> };
    expect(data.products).toHaveLength(1);
    expect(JSON.stringify(data)).not.toContain('777');
    expect(JSON.stringify(data)).not.toContain('1000.00');

    const detail = await callTool('get_product', { productId });
    expect(detail.envelope?.structuredContent?.success).toBe(true);
    const detailJson = JSON.stringify(detail.envelope?.structuredContent?.data);
    expect(detailJson).not.toContain('777');
    expect(detailJson).not.toContain('1000.00');
    expect(detailJson).not.toContain('cost');
  });

  it('reports stock only within the actor inventory scope', async () => {
    const view = await callTool('get_stock', { productId });
    const env = view.envelope?.structuredContent as { success: boolean; error?: { code: string } } | undefined;
    // The agent service user has no inventory role: the tool refuses rather
    // than guessing, and never widens store visibility.
    expect(env?.success).toBe(false);
    expect(env?.error?.code).toBe('FORBIDDEN');
  });
});

describe('MCP proposal workflow (end to end)', () => {
  it('proposes, refuses agent self-approval, then applies after a verified human assertion', async () => {
    const prepared = await callTool('prepare_product_content_update', {
      productId,
      title: 'Agent Proposed Title',
    });
    expect(prepared.envelope?.structuredContent?.success).toBe(true);
    const preparedData = prepared.envelope?.structuredContent?.data as {
      reference: string;
      status: string;
    };
    expect(preparedData.reference).toMatch(/^APR-/);
    expect(preparedData.status).toBe('PENDING');

    const stored = await prisma.product.findUniqueOrThrow({ where: { id: productId }, select: { title: true } });
    expect(stored.title).toBe(productTitle);

    const pending = await callTool('get_pending_approval', { reference: preparedData.reference });
    const pendingData = pending.envelope?.structuredContent?.data as { status: string; items: Array<{ title: string }> };
    expect(pendingData.status).toBe('PENDING');
    expect(pendingData.items[0]?.title).toBe(productTitle);

    // The agent service identity alone can never approve its own proposal.
    const selfApprove = await callTool('approve_pending_change', { reference: preparedData.reference });
    const selfEnv = selfApprove.envelope?.structuredContent as { success: boolean; error?: { code: string } };
    expect(selfEnv.success).toBe(false);
    expect(selfEnv.error?.code).toBe('APPROVAL_REQUIRED');

    // A verified human assertion approves + executes, exactly once.
    const assertion = assertionFor(approver.id);
    const approved = await callTool('approve_pending_change', { reference: preparedData.reference }, { 'x-bms-actor-assertion': assertion });
    const approvedEnv = approved.envelope?.structuredContent as { success: boolean; data?: { outcomes: Array<{ status: string }> } };
    expect(approvedEnv.success).toBe(true);
    expect(approvedEnv.data?.outcomes[0]?.status).toBe('APPLIED');

    const after = await prisma.product.findUniqueOrThrow({ where: { id: productId }, select: { title: true } });
    expect(after.title).toBe('Agent Proposed Title');

    // Replay of the same assertion is refused before the tool even runs.
    const replay = await callTool('approve_pending_change', { reference: preparedData.reference }, { 'x-bms-actor-assertion': assertion });
    expect(replay.status).toBe(401);
    expect((replay.body.error as { code: string }).code).toBe('UNAUTHENTICATED');
  });

  it('rejects forged, tampered, and expired assertions', async () => {
    const forged = assertionFor(approver.id, 'wrong-secret');
    const forgedRes = await rpc('tools/list', {}, { 'x-bms-actor-assertion': forged });
    expect(forgedRes.status).toBe(401);

    const valid = assertionFor(approver.id);
    const [payload] = valid.split('.');
    const tampered = `${Buffer.from(JSON.stringify({ iss: 'hermes-gateway', aud: 'bms-mcp', sub: '1', bmsUserId: approver.id, iat: 1, exp: 9999999999, jti: 'x' })).toString('base64url')}.${valid.split('.')[1]}`;
    expect(payload).toBeTruthy();
    const tamperedRes = await rpc('tools/list', {}, { 'x-bms-actor-assertion': tampered });
    expect(tamperedRes.status).toBe(401);

    const expired = assertionFor(approver.id, ASSERTION_SECRET, Math.floor(Date.now() / 1000) - 3600);
    const expiredRes = await rpc('tools/list', {}, { 'x-bms-actor-assertion': expired });
    expect(expiredRes.status).toBe(401);
  });

  it('rejects proposals carrying forbidden commercial fields', async () => {
    const prepared = await callTool('prepare_product_content_update', {
      productId,
      title: 'Sneaky Title',
      sellingPrice: '1.00',
    } as Record<string, unknown>);
    const env = prepared.envelope?.structuredContent as { success: boolean; error?: { code: string } } | undefined;
    // Strict tool schema: rejected before the tool runs (transport-level
    // validation error, isError) — never silently dropped into a proposal.
    expect(prepared.envelope?.isError === true || env?.success === false).toBe(true);
    expect(await prisma.approvalRequest.count()).toBe(0);
    const stored = await prisma.product.findUniqueOrThrow({ where: { id: productId }, select: { title: true } });
    expect(stored.title).toBe(productTitle);
  });

  it('prepares a media proposal without touching the product', async () => {
    const prepared = await callTool('prepare_product_media_update', {
      productId,
      primaryImage: '/media/agent-pick.jpg',
      images: [{ url: '/media/agent-pick.jpg', alt: 'Agent pick' }],
    });
    expect(prepared.envelope?.structuredContent?.success).toBe(true);
    const data = prepared.envelope?.structuredContent?.data as { reference: string };
    const stored = await prisma.product.findUniqueOrThrow({ where: { id: productId }, select: { primaryImage: true } });
    expect(stored.primaryImage).toBeNull();
    expect(data.reference).toMatch(/^APR-/);
  });
});

describe('MCP regional demand', () => {
  it('aggregates by district with no customer PII', async () => {
    const { createOrder, changeOrderStatus } = await import('@/features/orders/server');
    const stockItem = await prisma.stockItem.findFirstOrThrow({ where: { productId } });
    const order = await createOrder(admin, {
      storeId,
      channel: 'FACEBOOK',
      orderDate: '',
      customerId: null,
      customerName: unique('Buyer'),
      customerPhone: '01712345678',
      customerAltPhone: null,
      saveCustomer: false,
      deliveryAddress: '9 Secret Road',
      deliveryDistrict: 'Bogura',
      deliveryUpazila: 'Sadar',
      deliveryNote: null,
      internalNote: null,
      courierNote: null,
      lines: [{ stockItemId: stockItem.id, quantity: 2, unitPrice: '1000.00', discountType: null, discountValue: null }],
      deliveryCharge: '60.00',
      orderDiscountType: null,
      orderDiscountValue: null,
      amountPaid: null,
      idempotencyKey: unique('mcp-order'),
    });
    await changeOrderStatus(admin, { orderId: order.id, status: 'CONFIRMED', reason: 'Test' });

    const res = await callTool('get_regional_product_demand', { productId });
    const env = res.envelope?.structuredContent as { success: boolean; data?: { rows: Array<Record<string, unknown>> } };
    expect(env.success).toBe(true);
    const rows = env.data?.rows ?? [];
    expect(rows.length).toBeGreaterThan(0);
    expect(rows[0]).toMatchObject({ region: 'Bogura', demandUnits: 2 });
    const json = JSON.stringify(rows);
    expect(json).not.toContain('01712345678');
    expect(json).not.toContain('Secret Road');
    expect(json).not.toContain('Buyer');
  });
});
