import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@prisma/client';

import { createTestClient } from './setup';
import { createCategory, createStore, createUserContext, resetDatabase, stockIn, unique } from '../helpers/factories';
import { createProduct } from '@/features/catalogue/server';
import { POST } from '@/app/api/mcp/route';
import { TOOL_CAPABILITIES } from '@/features/agent/server';
import { applyApprovalRequest, approveApprovalRequest } from '@/features/approvals/server';
import { resolveExactProductSku } from '@/features/agent/application/tools';
import { McpToolError } from '@/features/agent/application/errors';
import type { SessionUser } from '@/lib/auth/session';
import type { CreateProductInput } from '@/features/catalogue/shared';

/**
 * MCP endpoint under the corrected single-admin model, through the real
 * Next route handler and Streamable HTTP transport:
 *
 * - ONE dedicated service API key authenticates the integration. No
 *   Telegram identity, no signed assertions, no BMS agent user account.
 * - The central capability map is enforced in the runtime path.
 * - Reads are all-store (orders from two stores are both visible).
 * - Product changes are proposal-only on MCP; an authenticated BMS
 *   administrator decides in the approval engine (as the /approvals UI
 *   does), then the existing catalogue command executes.
 * - Media writes are limited to create-folder / upload / move; no
 *   delete/trash tool exists.
 */

vi.mock('next/cache', async (importOriginal) => {
  const original = await importOriginal<typeof import('next/cache')>();
  return { ...original, revalidatePath: () => undefined, revalidateTag: () => undefined };
});

const AGENT_KEY = 'test-agent-service-key';
const PREVIOUS_KEY = 'test-previous-service-key';

let prisma: PrismaClient;
let admin: SessionUser;
let approver: SessionUser;
let storeA: string;
let storeB: string;
let productId: string;
let productTitle: string;
let productBaseSku: string;

beforeAll(() => {
  prisma = createTestClient();
});

afterAll(async () => {
  await prisma.$disconnect();
});

beforeEach(async () => {
  await resetDatabase(prisma);
  admin = await createUserContext(prisma, { isSuperAdmin: true });
  approver = await createUserContext(prisma, {
    globalPermissions: [
      'products.view',
      'products.content.edit',
      'products.media.manage',
      'products.stock_policy.manage',
      'products.archive',
      'products.restore',
      'approvals.view',
      'approvals.approve',
    ],
  });
  storeA = (await createStore(prisma, undefined, { defaultDeliveryCharge: '60.00' })).id;
  storeB = (await createStore(prisma, undefined, { defaultDeliveryCharge: '60.00' })).id;

  // corrected model: ONLY the service key (no user id, no assertion secret)
  process.env.BMS_AGENT_API_KEY = AGENT_KEY;
  delete process.env.BMS_AGENT_API_KEY_PREVIOUS;
  delete process.env.BMS_AGENT_USER_ID;
  delete process.env.BMS_AGENT_ASSERTION_SECRET;
  delete process.env.BMS_AGENT_ASSERTION_ISSUER;
  delete process.env.BMS_AGENT_ASSERTION_AUDIENCE;
  process.env.BMS_MCP_RATE_LIMIT_PER_MINUTE = '600';

  const category = await createCategory(prisma);
  productTitle = unique('McpProduct');
  productBaseSku = unique('MCPSKU').toUpperCase();
  const input = {
    title: productTitle,
    baseSku: productBaseSku,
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
  await stockIn(prisma, { storeId: storeA, stockItemId: stockItem.id, quantity: 10, actorName: admin.name });
  await stockIn(prisma, { storeId: storeB, stockItemId: stockItem.id, quantity: 5, actorName: admin.name });
});

type RpcResult = { status: number; body: Record<string, unknown> };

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
  return body.result as { structuredContent?: Record<string, unknown>; isError?: boolean } | undefined;
}

async function callTool(name: string, args: Record<string, unknown>, headers: Record<string, string> = {}) {
  const { status, body } = await rpc('tools/call', { name, arguments: args }, headers);
  return { status, body, envelope: toolEnvelope(body) };
}

async function makeOrder(storeId: string, quantity = 1, saveCustomer = false) {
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
    saveCustomer,
    deliveryAddress: '9 Secret Road',
    deliveryDistrict: 'Bogura',
    deliveryUpazila: 'Sadar',
    deliveryNote: null,
    internalNote: null,
    courierNote: null,
    lines: [{ stockItemId: stockItem.id, quantity, unitPrice: '1000.00', discountType: null, discountValue: null }],
    deliveryCharge: '60.00',
    orderDiscountType: null,
    orderDiscountValue: null,
    amountPaid: null,
    idempotencyKey: unique('mcp-order'),
  });
  await changeOrderStatus(admin, { orderId: order.id, status: 'CONFIRMED', reason: 'Test' });
  return order;
}

describe('MCP authentication (single service key)', () => {
  it('rejects missing and wrong keys, accepts the valid key', async () => {
    const noAuth = await rpc('tools/list', {}, { authorization: '' });
    expect(noAuth.status).toBe(401);
    expect((noAuth.body.error as { code: string }).code).toBe('UNAUTHENTICATED');

    const wrong = await rpc('tools/list', {}, { authorization: 'Bearer nope' });
    expect(wrong.status).toBe(401);
    expect((wrong.body.error as { code: string }).code).toBe('UNAUTHENTICATED');

    const ok = await rpc('tools/list', {});
    expect(ok.status).toBe(200);
  });

  it('accepts the previous key during rotation', async () => {
    process.env.BMS_AGENT_API_KEY_PREVIOUS = PREVIOUS_KEY;
    const res = await rpc('tools/list', {}, { authorization: `Bearer ${PREVIOUS_KEY}` });
    expect(res.status).toBe(200);
  });

  it('advertises exactly the corrected catalogue — no decision or deletion tools', async () => {
    const { status, body } = await rpc('tools/list', {});
    expect(status).toBe(200);
    const tools = (body.result as { tools: Array<{ name: string }> }).tools.map((t) => t.name).sort();
    expect(tools).toEqual(Object.keys(TOOL_CAPABILITIES).sort());
    expect(tools).toHaveLength(28);
    for (const forbidden of ['approve_pending_change', 'reject_pending_change']) {
      expect(tools).not.toContain(forbidden);
    }
    for (const name of tools) {
      expect(name).not.toMatch(/delete|trash|remove|purge|rename|copy/i);
    }
  });

  it('refuses to execute a decision tool that is not registered', async () => {
    const res = await callTool('approve_pending_change', { reference: 'APR-20261229-XXXXXX' });
    expect(res.envelope?.isError ?? res.status).not.toBe(200);
    expect(res.envelope?.structuredContent?.success).not.toBe(true);
  });
});

describe('all-store reads', () => {
  it('sees orders from every store and reads full order financials without PII leaks beyond the order itself', async () => {
    const a = await makeOrder(storeA, 2);
    const b = await makeOrder(storeB, 3);

    const search = await callTool('search_orders', { pageSize: 50 });
    const searchEnv = search.envelope?.structuredContent as { success: boolean; data: { orders: Array<{ id: string; storeId: string }>; total: number } };
    expect(searchEnv.success).toBe(true);
    const ids = searchEnv.data.orders.map((o) => o.id);
    expect(ids).toContain(a.id);
    expect(ids).toContain(b.id);

    const detail = await callTool('get_order', { code: b.code });
    const detailEnv = detail.envelope?.structuredContent as { success: boolean; data: Record<string, unknown> };
    expect(detailEnv.success).toBe(true);
    const data = detailEnv.data;
    expect(data.code).toBe(b.code);
    expect(data.status).toBe('CONFIRMED');
    expect(Array.isArray(data.lines)).toBe(true);
    const lines = data.lines as Array<Record<string, unknown>>;
    expect(lines[0]?.quantity).toBe(3);
    expect(lines[0]?.unitPrice).toBe('1000.00');
    const financials = data.financials as Record<string, unknown>;
    expect(financials.collectableAmount).toBe('3060.00');
  });

  it('exposes product pricing and cost to the administrator agent', async () => {
    const detail = await callTool('get_product', { productId });
    expect(detail.envelope?.structuredContent?.success).toBe(true);
    const json = JSON.stringify(detail.envelope?.structuredContent?.data);
    expect(json).toContain('777.00'); // cost
    expect(json).toContain('1000.00'); // selling price
  });

  it('reads stock across all stores', async () => {
    const res = await callTool('get_stock', { productId });
    const env = res.envelope?.structuredContent as { success: boolean; data: { totals: { available: number } } };
    expect(env.success).toBe(true);
    expect(env.data.totals.available).toBeGreaterThanOrEqual(15);
  });

  it('searches customers and purchases across stores without credential material', async () => {
    await makeOrder(storeB, 1, true);
    await prisma.purchase.create({
      data: {
        code: unique('PO'),
        storeId: storeB,
        purchaseDate: new Date(),
        vendorName: 'Acme Supplier',
      },
    });

    const customers = await callTool('search_customers', { query: '01712345678' });
    const cEnv = customers.envelope?.structuredContent as { success: boolean; data: { customers: Array<Record<string, unknown>> } };
    expect(cEnv.success).toBe(true);
    expect(cEnv.data.customers.length).toBeGreaterThan(0);
    const cJson = JSON.stringify(cEnv.data.customers);
    expect(cJson.toLowerCase()).not.toContain('password');
    expect(cJson.toLowerCase()).not.toContain('hash');

    const customerId = cEnv.data.customers[0]?.id as string;
    const detail = await callTool('get_customer', { customerId });
    const dEnv = detail.envelope?.structuredContent as { success: boolean; data: { recentOrdersTotal: number; primaryPhone?: string } };
    expect(dEnv.success).toBe(true);
    expect(dEnv.data.primaryPhone).toBe('01712345678');
    expect(dEnv.data.recentOrdersTotal).toBeGreaterThanOrEqual(1);

    const purchases = await callTool('search_purchases', {});
    const pEnv = purchases.envelope?.structuredContent as { success: boolean; data: { purchases: Array<Record<string, unknown>> } };
    expect(pEnv.success).toBe(true);
    expect(pEnv.data.purchases.some((p) => p.vendorName === 'Acme Supplier')).toBe(true);
  });

  it('aggregates regional demand by district with no customer PII', async () => {
    await makeOrder(storeA, 2);
    const res = await callTool('get_regional_product_demand', { productId });
    const env = res.envelope?.structuredContent as { success: boolean; data: { rows: Array<Record<string, unknown>> } };
    expect(env.success).toBe(true);
    expect(env.data.rows[0]).toMatchObject({ region: 'Bogura', demandUnits: 2 });
    const json = JSON.stringify(env.data.rows);
    expect(json).not.toContain('01712345678');
    expect(json).not.toContain('Secret Road');
  });
});

describe('product proposals (approval-bound)', () => {
  it('proposes, previews, then executes only after an administrator decision in the engine', async () => {
    const prepared = await callTool('prepare_product_content_update', {
      productId,
      title: 'Agent Proposed Title',
    });
    expect(prepared.envelope?.structuredContent?.success).toBe(true);
    const preparedData = prepared.envelope?.structuredContent?.data as { reference: string; status: string };
    expect(preparedData.reference).toMatch(/^APR-/);

    const stored = await prisma.product.findUniqueOrThrow({ where: { id: productId }, select: { title: true } });
    expect(stored.title).toBe(productTitle);

    const pending = await callTool('get_pending_approval', { reference: preparedData.reference });
    const pendingData = pending.envelope?.structuredContent?.data as {
      status: string;
      items: Array<{ preview: { changes?: Array<{ field: string; to: unknown }> } }>;
    };
    expect(pendingData.status).toBe('PENDING');
    expect(pendingData.items[0]?.preview.changes).toEqual([
      { field: 'title', label: 'Title', kind: 'changed', from: productTitle, to: 'Agent Proposed Title' },
    ]);

    // The administrator decides through the approval engine (the same
    // application services the /approvals UI server actions call).
    await approveApprovalRequest(approver, { reference: preparedData.reference });
    const applied = await applyApprovalRequest(approver, { reference: preparedData.reference });
    expect(applied.outcomes[0]?.status).toBe('APPLIED');
    expect((await prisma.product.findUniqueOrThrow({ where: { id: productId }, select: { title: true } })).title).toBe('Agent Proposed Title');
  });

  it('supports bulk approval of selected items through the engine', async () => {
    const category2 = await createCategory(prisma);
    const { id: secondProductId } = await createProduct(admin, {
      title: unique('Second'),
      baseSku: unique('SKU2').toUpperCase(),
      productType: 'REGULAR',
      brandId: null,
      description: null,
      sellingPrice: '500.00',
      discountPrice: null,
      lowStockThreshold: null,
      isFeatured: false,
      primaryImage: null,
      images: [],
      seoTitle: null,
      seoDescription: null,
      attributeIds: [],
      variants: [],
      categoryId: category2.id,
    } as unknown as CreateProductInput);
    const cat2 = { id: secondProductId };
    const mk = (pid: string, title: string) =>
      callTool('prepare_product_content_update', { productId: pid, title });
    const first = await mk(productId, 'Bulk One');
    const second = await mk(cat2.id, 'Bulk Two');
    const refFirst = (first.envelope?.structuredContent?.data as { reference: string }).reference;
    const refSecond = (second.envelope?.structuredContent?.data as { reference: string }).reference;
    expect(refFirst).toBeTruthy();
    expect(refSecond).toBeTruthy();

    // Bulk-decide API exercised directly (UI selection semantics are
    // covered in approvals-engine.test.ts against one multi-item request).
    await approveApprovalRequest(approver, { reference: refFirst });
    await approveApprovalRequest(approver, { reference: refSecond });
    await applyApprovalRequest(approver, { reference: refFirst });
    await applyApprovalRequest(approver, { reference: refSecond });
    expect((await prisma.product.findUniqueOrThrow({ where: { id: productId }, select: { title: true } })).title).toBe('Bulk One');
    expect((await prisma.product.findUniqueOrThrow({ where: { id: cat2.id }, select: { title: true } })).title).toBe('Bulk Two');
  });

  it('rejects proposals carrying forbidden commercial fields', async () => {
    const prepared = await callTool('prepare_product_content_update', {
      productId,
      title: 'Sneaky Title',
      sellingPrice: '1.00',
    } as Record<string, unknown>);
    expect(prepared.envelope?.isError === true || prepared.envelope?.structuredContent?.success === false).toBe(true);
    expect(await prisma.approvalRequest.count()).toBe(0);
  });

  it('rejects protocol-relative media URLs in proposals', async () => {
    const prepared = await callTool('prepare_product_media_update', {
      productId,
      images: [{ url: '//evil.example/x.jpg', alt: 'x' }],
    });
    const env = prepared.envelope?.structuredContent as { success: boolean; error?: { code: string } } | undefined;
    expect(env?.success).toBe(false);
    expect(env?.error?.code).toBe('VALIDATION_ERROR');
    expect(await prisma.approvalRequest.count()).toBe(0);
  });
});

describe('media library operations', () => {
  const PNG_1X1 = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=',
    'base64',
  );

  it('creates a folder, uploads a validated image, and moves it', async () => {
    const folder = await callTool('create_media_folder', { name: unique('AgentFolder') });
    expect(folder.envelope?.structuredContent?.success).toBe(true);
    const folderData = folder.envelope?.structuredContent?.data as { id: string; name: string };
    expect(folderData.id).toBeTruthy();

    const uploaded = await callTool('upload_media', {
      filename: 'pixel.png',
      contentBase64: PNG_1X1.toString('base64'),
      mimeType: 'image/png',
    });
    expect(uploaded.envelope?.structuredContent?.success).toBe(true);
    const uploadedData = uploaded.envelope?.structuredContent?.data as { id: string; mimeType: string };
    expect(uploadedData.mimeType).toBe('image/png');

    const moved = await callTool('move_media', { assetIds: [uploadedData.id], folderId: folderData.id });
    expect(moved.envelope?.structuredContent?.success).toBe(true);
    const movedData = moved.envelope?.structuredContent?.data as { moved: Array<{ id: string; folderId: string | null }> };
    expect(movedData.moved[0]?.folderId).toBe(folderData.id);
  });

  it('rejects content whose bytes do not match the claimed image type', async () => {
    const fake = Buffer.from('this is definitely not a png file at all........').toString('base64');
    const uploaded = await callTool('upload_media', {
      filename: 'fake.png',
      contentBase64: fake,
      mimeType: 'image/png',
    });
    expect(uploaded.envelope?.structuredContent?.success).not.toBe(true);
    expect(await prisma.mediaAsset.count()).toBe(0);
  });

  it('blocks SSRF targets in URL import', async () => {
    const res = await callTool('upload_media_from_url', { url: 'http://127.0.0.1:5434/secret.png' });
    expect(res.envelope?.structuredContent?.success).not.toBe(true);
    expect(await prisma.mediaAsset.count()).toBe(0);
  });

  it('returns external image candidates with unverified licence labels', async () => {
    const fetchStub = vi.fn(async () => new Response(JSON.stringify({
      results: [{
        title: 'Red shoe product shot',
        url: 'https://images.example.test/shoe.jpg',
        foreign_landing_url: 'https://example.test/photos/123',
        license: 'by',
        license_version: '4.0',
        creator: 'Jane Photographer',
        attribution: 'Jane Photographer',
        width: 1600,
        height: 1200,
      }],
    }), { status: 200, headers: { 'content-type': 'application/json' } }));
    vi.stubGlobal('fetch', fetchStub);
    try {
      const res = await callTool('search_product_images', { query: productTitle });
      const env = res.envelope?.structuredContent as {
        success: boolean;
        data: { externalCandidates: Array<Record<string, unknown>> };
      };
      expect(env.success).toBe(true);
      expect(env.data.externalCandidates).toHaveLength(1);
      expect(env.data.externalCandidates[0]).toMatchObject({
        url: 'https://images.example.test/shoe.jpg',
        sourcePageUrl: 'https://example.test/photos/123',
        provider: 'openverse',
        license: 'BY 4.0',
        licenseVerified: false,
      });
      expect(String(env.data.externalCandidates[0]?.licenseLabel)).toContain('unverified');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('exact SKU resolution', () => {
  it('resolves exact base and variant SKUs to their parent product', async () => {
    const byBase = await resolveExactProductSku(productBaseSku.toLowerCase());
    expect(byBase.productId).toBe(productId);
    expect(byBase.matched).toBe('BASE_SKU');
  });

  it('throws NOT_FOUND for unknown SKUs instead of guessing', async () => {
    await expect(resolveExactProductSku(unique('NOPE'))).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('throws on ambiguity instead of silently picking the first product', async () => {
    const category = await createCategory(prisma);
    const ambiguousSku = unique('AMB').toUpperCase();
    // Catalogue commands correctly forbid reusing a SKU across products, so
    // an ambiguous state can only exist via direct/imported data — build it
    // with Prisma rows to prove the resolver refuses to guess.
    const baseOwner = await prisma.product.create({
      data: {
        title: unique('BaseOwner'),
        slug: unique('base-owner'),
        baseSku: ambiguousSku,
        productType: 'REGULAR',
        sellingPrice: '10.00',
        categoryId: category.id,
      },
    });
    const variantOwner = await prisma.product.create({
      data: {
        title: unique('VariantOwner'),
        slug: unique('variant-owner'),
        baseSku: unique('OTHER').toUpperCase(),
        productType: 'VARIANT',
        sellingPrice: '10.00',
        categoryId: category.id,
      },
    });
    await prisma.productVariant.create({
      data: { productId: variantOwner.id, sku: ambiguousSku, label: 'Default' },
    });
    expect(baseOwner.id).toBeTruthy();

    await expect(resolveExactProductSku(ambiguousSku)).rejects.toBeInstanceOf(McpToolError);
    await expect(resolveExactProductSku(ambiguousSku)).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });
});

describe('rate limiting', () => {
  it('limits per actor with a 429 RATE_LIMITED envelope', async () => {
    process.env.BMS_MCP_RATE_LIMIT_PER_MINUTE = '3';
    try {
      for (let i = 0; i < 3; i += 1) {
        const res = await rpc('tools/list', {});
        // earlier tests in this file may have consumed some budget
        if (res.status === 200) continue;
        expect(res.status).toBe(429);
        break;
      }
      // Exhaust any remaining budget deterministically.
      let limited: RpcResult | null = null;
      for (let i = 0; i < 6 && !limited; i += 1) {
        const res = await rpc('tools/list', {});
        if (res.status === 429) limited = res;
      }
      expect(limited).not.toBeNull();
      expect((limited!.body.error as { code: string }).code).toBe('RATE_LIMITED');
    } finally {
      process.env.BMS_MCP_RATE_LIMIT_PER_MINUTE = '600';
    }
  });
});

// ---------------------------------------------------------------------------
// Extended catalogue proposals, batches, forbidden fields, and accuracy
// ---------------------------------------------------------------------------

async function approveAndApply(reference: string) {
  await approveApprovalRequest(approver, { reference });
  return applyApprovalRequest(approver, { reference });
}

type EnvelopeData = {
  reference: string;
  note: string;
  items: Array<{ preview: { changes?: unknown; variant?: { sku?: string } } }>;
  totals: { available: number };
  stores: string[];
  recommendations: Array<{
    orderedUnits?: number;
    leadTimeDays?: number;
    leadTimeSource?: string;
    leadTimeSamples?: number;
  }>;
  [key: string]: unknown;
};

function envelopeData(res: Awaited<ReturnType<typeof callTool>>): EnvelopeData {
  return (res.envelope?.structuredContent?.data ?? {}) as EnvelopeData;
}

function expectToolRejected(res: Awaited<ReturnType<typeof callTool>>) {
  expect(res.envelope?.isError === true || res.envelope?.structuredContent?.success === false).toBe(true);
}

async function makeSecondProduct() {
  const category = await createCategory(prisma);
  const { id } = await createProduct(admin, {
    title: unique('SecondProduct'),
    baseSku: unique('SECOND').toUpperCase(),
    productType: 'REGULAR',
    brandId: null,
    description: null,
    sellingPrice: '500.00',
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
  } as unknown as CreateProductInput);
  const stockItem = await prisma.stockItem.findFirstOrThrow({ where: { productId: id } });
  return { productId: id, stockItemId: stockItem.id };
}

async function makeVariantProduct(variantSkus: string[]) {
  // Catalogue create enforces distinct attribute combinations, so
  // multi-variant fixtures are seeded directly with distinct combos.
  if (variantSkus.length > 1) return makeVariantProductDirect(variantSkus);
  const category = await createCategory(prisma);
  const { id } = await createProduct(admin, {
    title: unique('VariantProduct'),
    baseSku: unique('VARBASE').toUpperCase(),
    productType: 'VARIANT',
    brandId: null,
    description: null,
    sellingPrice: '1000.00',
    discountPrice: null,
    lowStockThreshold: null,
    isFeatured: false,
    primaryImage: null,
    images: [],
    seoTitle: null,
    seoDescription: null,
    attributeIds: [],
    variants: variantSkus.map((sku) => ({
      sku,
      label: null,
      attributeValueIds: {},
      sellingPrice: '1000.00',
      cost: '100.00',
      isActive: true,
    })),
    categoryId: category.id,
  } as unknown as CreateProductInput);
  const variants = await prisma.productVariant.findMany({ where: { productId: id }, orderBy: { sku: 'asc' } });
  return { productId: id, variants };
}

async function makeOrderFor(
  stockItemId: string,
  storeId: string,
  quantity = 1,
  opts: { district?: string; orderDate?: string } = {},
) {
  const { createOrder, changeOrderStatus } = await import('@/features/orders/server');
  const order = await createOrder(admin, {
    storeId,
    channel: 'FACEBOOK',
    orderDate: opts.orderDate ?? '',
    customerId: null,
    customerName: unique('Buyer'),
    customerPhone: '01712345678',
    customerAltPhone: null,
    saveCustomer: false,
    deliveryAddress: '9 Secret Road',
    deliveryDistrict: opts.district ?? 'Bogura',
    deliveryUpazila: 'Sadar',
    deliveryNote: null,
    internalNote: null,
    courierNote: null,
    lines: [{ stockItemId, quantity, unitPrice: '1000.00', discountType: null, discountValue: null }],
    deliveryCharge: '60.00',
    orderDiscountType: null,
    orderDiscountValue: null,
    amountPaid: null,
    idempotencyKey: unique('mcp-order-x'),
  });
  await changeOrderStatus(admin, { orderId: order.id, status: 'CONFIRMED', reason: 'Test' });
  return order;
}

describe('catalogue proposals (classification, status, stock policy, variants, details)', () => {
  it('proposes brand + featured changes and applies them only after approval', async () => {
    const brand = await prisma.brand.create({ data: { name: unique('Brand'), slug: unique('brand') } });
    const prepared = await callTool('prepare_product_classification_update', {
      productId,
      brandId: brand.id,
      isFeatured: true,
    });
    expect(prepared.envelope?.structuredContent?.success).toBe(true);
    const data = envelopeData(prepared);
    expect((await prisma.product.findUniqueOrThrow({ where: { id: productId }, select: { brandId: true, isFeatured: true } })).brandId).toBeNull();

    await approveAndApply(data.reference as string);
    const after = await prisma.product.findUniqueOrThrow({ where: { id: productId }, select: { brandId: true, isFeatured: true } });
    expect(after.brandId).toBe(brand.id);
    expect(after.isFeatured).toBe(true);

    // Clearing the brand via null.
    const cleared = await callTool('prepare_product_classification_update', { productId, brandId: null });
    await approveAndApply(envelopeData(cleared).reference as string);
    expect((await prisma.product.findUniqueOrThrow({ where: { id: productId }, select: { brandId: true } })).brandId).toBeNull();
  });

  it('proposes status changes through the lifecycle handlers', async () => {
    const deactivated = await callTool('prepare_product_status_update', { productId, status: 'INACTIVE' });
    expect(deactivated.envelope?.structuredContent?.success).toBe(true);
    const requests = envelopeData(deactivated).requests as Array<{ reference: string; actionType: string }>;
    expect(requests).toHaveLength(1);
    expect(requests[0]?.actionType).toBe('product.deactivate');
    expect((await prisma.product.findUniqueOrThrow({ where: { id: productId }, select: { status: true } })).status).toBe('ACTIVE');

    await approveAndApply(requests[0]!.reference);
    expect((await prisma.product.findUniqueOrThrow({ where: { id: productId }, select: { status: true } })).status).toBe('INACTIVE');

    const activated = await callTool('prepare_product_status_update', { productId, status: 'ACTIVE' });
    const activateRequests = envelopeData(activated).requests as Array<{ reference: string; actionType: string }>;
    expect(activateRequests[0]?.actionType).toBe('product.activate');
    await approveAndApply(activateRequests[0]!.reference);
    expect((await prisma.product.findUniqueOrThrow({ where: { id: productId }, select: { status: true } })).status).toBe('ACTIVE');
  });

  it('proposes low-stock thresholds (product default and variant overrides)', async () => {
    const prepared = await callTool('prepare_product_stock_policy_update', { productId, lowStockThreshold: 4 });
    expect(prepared.envelope?.structuredContent?.success).toBe(true);
    await approveAndApply(envelopeData(prepared).reference as string);
    expect((await prisma.product.findUniqueOrThrow({ where: { id: productId }, select: { lowStockThreshold: true } })).lowStockThreshold).toBe(4);

    const { productId: variantProductId, variants } = await makeVariantProduct([unique('VT1').toUpperCase()]);
    const variant = variants[0]!;
    const vPrepared = await callTool('prepare_product_stock_policy_update', {
      productId: variantProductId,
      variantThresholds: [{ variantId: variant.id, lowStockThreshold: 9 }],
    });
    expect(vPrepared.envelope?.structuredContent?.success).toBe(true);
    await approveAndApply(envelopeData(vPrepared).reference as string);
    expect((await prisma.productVariant.findUniqueOrThrow({ where: { id: variant.id }, select: { lowStockThreshold: true } })).lowStockThreshold).toBe(9);
  });

  it('proposes variant image + active changes, several variants of one product in a batch', async () => {
    const { productId: variantProductId, variants } = await makeVariantProduct([
      unique('VRED').toUpperCase(),
      unique('VBLU').toUpperCase(),
    ]);
    const [blue, red] = variants; // ordered by sku asc; just use both ids
    const prepared = await callTool('prepare_product_variant_media_update', {
      items: [
        { productId: variantProductId, variantId: red!.id, imageUrl: '/media/red.jpg', isActive: false },
        { productId: variantProductId, variantId: blue!.id, imageUrl: '/media/blue.jpg' },
      ],
    });
    expect(prepared.envelope?.structuredContent?.success).toBe(true);
    const data = envelopeData(prepared);
    expect(data.items).toHaveLength(2);

    const applied = await approveAndApply(data.reference as string);
    expect(applied.outcomes.filter((o) => o.status === 'APPLIED')).toHaveLength(2);

    const redAfter = await prisma.productVariant.findUniqueOrThrow({
      where: { id: red!.id },
      select: { imageUrl: true, isActive: true },
    });
    expect(redAfter).toEqual({ imageUrl: '/media/red.jpg', isActive: false });
    const blueAfter = await prisma.productVariant.findUniqueOrThrow({
      where: { id: blue!.id },
      select: { imageUrl: true, isActive: true },
    });
    expect(blueAfter.imageUrl).toBe('/media/blue.jpg');
    expect(blueAfter.isActive).toBe(true);

    // Preview carries variant identity (SKU read-only) for the approver.
    const pending = await callTool('get_pending_approval', { reference: data.reference });
    const preview = envelopeData(pending).items[0].preview as { variant?: { sku?: string } };
    expect(preview.variant?.sku).toBeTruthy();
  });

  it('proposes additional-details fields through the content tool', async () => {
    const prepared = await callTool('prepare_product_content_update', {
      productId,
      weightGrams: 640,
      countryOfOrigin: 'Bangladesh',
      warrantyMonths: 12,
      productLengthMm: 300,
    });
    expect(prepared.envelope?.structuredContent?.success).toBe(true);
    await approveAndApply(envelopeData(prepared).reference as string);
    const after = await prisma.product.findUniqueOrThrow({
      where: { id: productId },
      select: { weightGrams: true, countryOfOrigin: true, warrantyMonths: true, productLengthMm: true },
    });
    expect(after).toEqual({ weightGrams: 640, countryOfOrigin: 'Bangladesh', warrantyMonths: 12, productLengthMm: 300 });
  });
});

describe('forbidden product fields are rejected in every layer', () => {
  it('rejects a mixed permitted + category payload as a whole (no request created)', async () => {
    const brand = await prisma.brand.create({ data: { name: unique('Brand'), slug: unique('brand') } });
    const res = await callTool('prepare_product_classification_update', {
      productId,
      brandId: brand.id,
      categoryId: 'some-category',
    } as Record<string, unknown>);
    expectToolRejected(res);
    expect(await prisma.approvalRequest.count()).toBe(0);
    expect((await prisma.product.findUniqueOrThrow({ where: { id: productId }, select: { brandId: true } })).brandId).toBeNull();
  });

  it('rejects SKU, barcode, price and cost fields on variant media proposals', async () => {
    const { productId: variantProductId, variants } = await makeVariantProduct([unique('VF1').toUpperCase()]);
    const variantId = variants[0]!.id;
    for (const extra of [
      { sku: 'NEW-SKU' },
      { barcode: '1234567890123' },
      { sellingPrice: '1.00' },
      { discountPrice: '1.00' },
      { cost: '1.00' },
      { attributeValueIds: { a: 'b' } },
      { label: 'Renamed' },
    ]) {
      const res = await callTool('prepare_product_variant_media_update', {
        productId: variantProductId,
        variantId,
        imageUrl: '/media/x.jpg',
        ...extra,
      } as Record<string, unknown>);
      expectToolRejected(res);
    }
    expect(await prisma.approvalRequest.count()).toBe(0);
  });

  it('rejects price, cost, SKU, slug, type and attribute fields on content proposals', async () => {
    for (const extra of [
      { sellingPrice: '1.00' },
      { discountPrice: '1.00' },
      { baseCost: '1.00' },
      { baseSku: 'NEW-SKU' },
      { barcode: '1234567890123' },
      { slug: 'new-slug' },
      { productType: 'VARIANT' },
      { attributeIds: ['a'] },
      { status: 'INACTIVE' },
      { categoryId: 'x' },
      { variants: [] },
    ]) {
      const res = await callTool('prepare_product_content_update', {
        productId,
        title: 'Legit Title',
        ...extra,
      } as Record<string, unknown>);
      expectToolRejected(res);
    }
    expect(await prisma.approvalRequest.count()).toBe(0);
  });

  it('rejects ARCHIVED status proposals at the schema', async () => {
    const res = await callTool('prepare_product_status_update', {
      productId,
      status: 'ARCHIVED',
    } as Record<string, unknown>);
    expectToolRejected(res);
    expect(await prisma.approvalRequest.count()).toBe(0);
  });

  it('exposes no product creation/deletion or inventory mutation tools', async () => {
    const { body } = await rpc('tools/list', {});
    const tools = (body.result as { tools: Array<{ name: string }> }).tools.map((t) => t.name);
    for (const forbidden of ['create_product', 'delete_product', 'archive_product', 'update_price', 'set_cost', 'adjust_stock']) {
      expect(tools).not.toContain(forbidden);
    }
  });
});

describe('multi-product proposals', () => {
  it('creates one request with many items and applies each after approval', async () => {
    const second = await makeSecondProduct();
    const prepared = await callTool('prepare_product_content_update', {
      items: [
        { productId, title: 'Batch Title One' },
        { productId: second.productId, seoTitle: 'Batch SEO Two', weightGrams: 100 },
      ],
    });
    expect(prepared.envelope?.structuredContent?.success).toBe(true);
    const data = envelopeData(prepared);
    expect(data.reference).toMatch(/^APR-/);
    expect(data.items).toHaveLength(2);
    expect(data.note).toContain('Nothing has been changed yet');

    // Neither product changed before approval.
    expect((await prisma.product.findUniqueOrThrow({ where: { id: productId }, select: { title: true } })).title).toBe(productTitle);
    expect((await prisma.product.findUniqueOrThrow({ where: { id: second.productId }, select: { seoTitle: true } })).seoTitle).toBeNull();

    const applied = await approveAndApply(data.reference as string);
    expect(applied.outcomes.filter((o) => o.status === 'APPLIED')).toHaveLength(2);
    expect((await prisma.product.findUniqueOrThrow({ where: { id: productId }, select: { title: true } })).title).toBe('Batch Title One');
    const secondAfter = await prisma.product.findUniqueOrThrow({
      where: { id: second.productId },
      select: { seoTitle: true, weightGrams: true },
    });
    expect(secondAfter).toMatchObject({ seoTitle: 'Batch SEO Two', weightGrams: 100 });
  });

  it('rejects the whole batch when any item is invalid (no partial request)', async () => {
    const res = await callTool('prepare_product_content_update', {
      items: [
        { productId, title: 'Perfectly Fine' },
        { productId: '0000000000000000000000missing', title: 'Broken' },
      ],
    });
    expectToolRejected(res);
    expect(await prisma.approvalRequest.count()).toBe(0);
  });

  it('rejects duplicate products inside one batch call', async () => {
    const res = await callTool('prepare_product_content_update', {
      items: [
        { productId, title: 'First' },
        { productId, seoTitle: 'Second' },
      ],
    });
    expectToolRejected(res);
    expect(await prisma.approvalRequest.count()).toBe(0);
  });

  it('batches media proposals across products', async () => {
    const second = await makeSecondProduct();
    const prepared = await callTool('prepare_product_media_update', {
      items: [
        { productId, primaryImage: '/media/one.jpg' },
        { productId: second.productId, images: [{ url: '/media/two.jpg', alt: 'Two' }] },
      ],
    });
    expect(prepared.envelope?.structuredContent?.success).toBe(true);
    const data = envelopeData(prepared);
    expect(data.items).toHaveLength(2);
    await approveAndApply(data.reference as string);
    expect((await prisma.product.findUniqueOrThrow({ where: { id: productId }, select: { primaryImage: true } })).primaryImage).toBe('/media/one.jpg');
    expect((await prisma.product.findUniqueOrThrow({ where: { id: second.productId }, select: { primaryImage: true } })).primaryImage).toBeNull();
    const images = await prisma.productImage.findMany({ where: { productId: second.productId } });
    expect(images.map((i) => i.url)).toEqual(['/media/two.jpg']);
  });

  it('keeps complete long values in MCP previews (no truncation)', async () => {
    const longDescription = 'L'.repeat(4000);
    const prepared = await callTool('prepare_product_content_update', { productId, description: longDescription });
    expect(prepared.envelope?.structuredContent?.success).toBe(true);
    const pending = await callTool('get_pending_approval', { reference: envelopeData(prepared).reference });
    const changes = envelopeData(pending).items[0].preview.changes as Array<Record<string, unknown>>;
    const description = changes.find((c) => c.field === 'description');
    expect(description?.to).toBe(longDescription);
    expect(description?.kind).toBe('changed');
  });
});

describe('inactive-store historical inventory reads', () => {
  it('keeps inactive-store stock and movements readable for the agent', async () => {
    const storeC = await createStore(prisma, unique('DormantStore'), { defaultDeliveryCharge: '60.00' });
    const stockItem = await prisma.stockItem.findFirstOrThrow({ where: { productId } });
    await stockIn(prisma, { storeId: storeC.id, stockItemId: stockItem.id, quantity: 7, actorName: admin.name });
    await prisma.store.update({ where: { id: storeC.id }, data: { isActive: false } });

    const stock = await callTool('get_stock', { productId });
    const stockData = envelopeData(stock);
    expect(stockData.totals.available).toBeGreaterThanOrEqual(15);
    expect(stockData.stores).toContain(storeC.name);

    // All of this product's movements (page through recent ones) include the
    // inactive store's stock-in movement, and the store filter works too.
    const scoped = await callTool('get_inventory_movements', { storeId: storeC.id, stockItemId: stockItem.id, pageSize: 50 });
    const scopedRows = envelopeData(scoped).movements as Array<{
      sourceStore?: { name?: string } | null;
      destinationStore?: { name?: string } | null;
    }>;
    expect(scopedRows.length).toBeGreaterThanOrEqual(1);
    expect(scopedRows.every((m) => m.sourceStore?.name === storeC.name || m.sourceStore === null)).toBe(true);
    expect(scopedRows.some((m) => m.destinationStore?.name === storeC.name)).toBe(true);
  });
});

describe('recommendation accuracy', () => {
  it('filters regional demand by the requested product', async () => {
    const second = await makeSecondProduct();
    await stockIn(prisma, { storeId: storeA, stockItemId: second.stockItemId, quantity: 10, actorName: admin.name });
    const stockItem = await prisma.stockItem.findFirstOrThrow({ where: { productId } });
    await makeOrderFor(stockItem.id, storeA, 2, { district: 'Bogura' });
    await makeOrderFor(second.stockItemId, storeA, 5, { district: 'Bogura' });

    const res = await callTool('get_regional_product_demand', { productId });
    const rows = envelopeData(res).rows as Array<{ region: string; demandUnits: number }>;
    expect(rows[0]).toMatchObject({ region: 'Bogura', demandUnits: 2 });
  });

  it('respects the requested purchase-recommendation window', async () => {
    const stockItem = await prisma.stockItem.findFirstOrThrow({ where: { productId } });
    const fortyDaysAgo = new Date(Date.now() - 40 * 86_400_000).toISOString().slice(0, 10);
    await makeOrderFor(stockItem.id, storeA, 10, { orderDate: fortyDaysAgo });

    const shortWindow = await callTool('get_purchase_recommendations', { productId, windowDays: 7 });
    const shortRec = envelopeData(shortWindow).recommendations[0];
    expect(shortRec.orderedUnits).toBe(0);

    const longWindow = await callTool('get_purchase_recommendations', { productId, windowDays: 60 });
    const longRec = envelopeData(longWindow).recommendations[0];
    expect(longRec.orderedUnits).toBe(10);
  });

  it('measures lead time from actual purchase-to-receipt history', async () => {
    // Use a fresh product: the shared fixture's stockIn() calls create
    // same-day purchase/receipt pairs whose 0-day leads would skew the median.
    const fresh = await makeSecondProduct();
    const stockItem = await prisma.stockItem.findFirstOrThrow({ where: { id: fresh.stockItemId } });
    const purchasedAt = new Date(Date.now() - 20 * 86_400_000);
    const purchase = await prisma.purchase.create({
      data: {
        code: unique('PO'),
        storeId: storeA,
        status: 'COMPLETE',
        purchaseDate: purchasedAt,
        vendorName: 'Lead Vendor',
      },
    });
    const line = await prisma.purchaseLine.create({
      data: {
        purchaseId: purchase.id,
        stockItemId: stockItem.id,
        orderedQuantity: 10,
        receivedQuantity: 10,
        unitCost: '50.00',
        snapshotTitle: 'Lead Test Product',
        snapshotSku: stockItem.sku,
      },
    });
    await prisma.purchaseReceipt.create({
      data: {
        code: unique('RCPT'),
        purchaseId: purchase.id,
        storeId: storeA,
        receivedAt: new Date(purchasedAt.getTime() + 10 * 86_400_000),
        lines: {
          create: [
            {
              purchaseLineId: line.id,
              stockItemId: stockItem.id,
              quantity: 10,
              unitCost: '50.00',
              lineTotal: '500.00',
              snapshotTitle: productTitle,
              snapshotSku: stockItem.sku,
            },
          ],
        },
      },
    });

    const res = await callTool('get_purchase_recommendations', { productId: fresh.productId });
    const rec = envelopeData(res).recommendations[0];
    expect(rec.leadTimeDays).toBe(10);
    expect(rec.leadTimeSource).toContain('median actual');
    expect(rec.leadTimeSamples).toBe(1);
  });
});

describe('authentication edge cases', () => {
  it('disables the endpoint with 503 when no service key is configured', async () => {
    const saved = process.env.BMS_AGENT_API_KEY;
    delete process.env.BMS_AGENT_API_KEY;
    try {
      const res = await rpc('tools/list', {});
      expect(res.status).toBe(503);
    } finally {
      process.env.BMS_AGENT_API_KEY = saved;
    }
  });

  it('never leaks the service key into responses', async () => {
    const { body } = await rpc('tools/list', {});
    expect(JSON.stringify(body)).not.toContain(AGENT_KEY);
  });
});

describe('exact SKU near-misses', () => {
  it('never resolves a similar-but-not-identical SKU to a product', async () => {
    await expect(resolveExactProductSku(`${productBaseSku}X`)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(resolveExactProductSku(productBaseSku.slice(0, -1))).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(resolveExactProductSku(` ${productBaseSku} `)).resolves.toMatchObject({ productId });
  });
});

async function makeVariantProductDirect(variantSkus: string[]) {
  const { createAttribute } = await import('@/features/settings/server');
  const attribute = await createAttribute(admin, {
    name: unique('Size'),
    values: variantSkus.map((sku) => `opt-${sku}`),
  });
  const attributeValues = await prisma.attributeValue.findMany({
    where: { attributeId: attribute.id },
    orderBy: { position: 'asc' },
  });
  const category = await createCategory(prisma);
  const { id } = await createProduct(admin, {
    title: unique('VariantProductDirect'),
    baseSku: unique('VARBASE').toUpperCase(),
    productType: 'VARIANT',
    brandId: null,
    description: null,
    sellingPrice: '1000.00',
    discountPrice: null,
    lowStockThreshold: null,
    isFeatured: false,
    primaryImage: null,
    images: [],
    seoTitle: null,
    seoDescription: null,
    attributeIds: [attribute.id],
    variants: variantSkus.map((sku, index) => ({
      sku,
      label: null,
      attributeValueIds: { [attribute.id]: attributeValues[index]!.id },
      sellingPrice: '1000.00',
      cost: '100.00',
      isActive: true,
    })),
    categoryId: category.id,
  } as unknown as CreateProductInput);
  const variants = await prisma.productVariant.findMany({ where: { productId: id }, orderBy: { sku: 'asc' } });
  return { productId: id, variants };
}
