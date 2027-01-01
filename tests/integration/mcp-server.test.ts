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
 * - Media writes are limited to create-folder / rename-folder / upload /
 *   rename-file / move; no delete/trash tool exists.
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
    expect(tools).toHaveLength(38);
    for (const forbidden of ['approve_pending_change', 'reject_pending_change']) {
      expect(tools).not.toContain(forbidden);
    }
    // No deletion/copy-class tools ever; rename_* ARE in the catalogue by
    // design (rename_media / rename_folder) and are permission-gated.
    for (const name of tools) {
      expect(name).not.toMatch(/delete|trash|remove|purge|copy/i);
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
        // Seeded as already confirmed: lead-time statistics count confirmed receipts only.
        confirmedAt: new Date(purchasedAt.getTime() + 10 * 86_400_000),
        confirmedByName: 'Seed Receiver',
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

// ---------------------------------------------------------------------------
// Media browsing / viewing / upload integrity (granular permissions,
// byte-level upload proof, retry dedupe, batch partial failures).
// ---------------------------------------------------------------------------

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { buildMcpServer } from '@/features/agent/server';
import { agentMediaPermissionsFromEnv, createAgentActor } from '@/features/agent/application/auth';
import { getMediaContext } from '@/features/media/server';
import { prisma as dbPrisma } from '@/lib/db';

const MEDIA_PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=',
  'base64',
);

/** Minimal PNG header declaring 3x5 — enough for signature sniffing + dimension probing. */
function sizedPng(width: number, height: number): Buffer {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // truecolor
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    return Buffer.concat([len, Buffer.from(type, 'ascii'), data, Buffer.alloc(4)]);
  };
  return Buffer.concat([signature, chunk('IHDR', ihdr), chunk('IEND', Buffer.alloc(0))]);
}

type ToolData = Record<string, unknown>;

async function uploadViaMcp(filename: string, bytes: Buffer, extra: Record<string, unknown> = {}) {
  const res = await callTool('upload_media', {
    filename,
    contentBase64: bytes.toString('base64'),
    ...extra,
  });
  return res.envelope?.structuredContent as { success: boolean; data?: ToolData; error?: { code: string; message: string } };
}

describe('media browsing, inspection and viewing', () => {
  it('lists, searches, filters, paginates and inspects media without leaking storage keys', async () => {
    const folderRes = await callTool('create_media_folder', { name: unique('BrowseFolder') });
    const folderId = (folderRes.envelope?.structuredContent?.data as ToolData).id as string;

    const inFolder = await uploadViaMcp(`${unique('Alpha')}.png`, MEDIA_PNG_1X1, { folderId });
    expect(inFolder.success).toBe(true);
    const atRoot = await uploadViaMcp(`${unique('Beta')}.png`, MEDIA_PNG_1X1);
    expect(atRoot.success).toBe(true);
    const text = await uploadViaMcp(`${unique('Notes')}.txt`, Buffer.from('hello media library', 'utf8'), {
      mimeType: 'text/plain',
    });
    expect(text.success).toBe(true);

    // Library-wide list with MIME filter: only images.
    const images = await callTool('list_media', { mimeType: 'image/png', pageSize: 50 });
    const imagesData = images.envelope?.structuredContent?.data as {
      assets: ToolData[]; pagination: { total: number };
    };
    expect(imagesData.assets.every((a) => a.mimeType === 'image/png')).toBe(true);
    expect(imagesData.pagination.total).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify(imagesData)).not.toContain('storageKey');

    // Folder-scoped list returns only that folder's file.
    const folderList = await callTool('list_media', { folderId, pageSize: 50 });
    const folderData = folderList.envelope?.structuredContent?.data as { assets: ToolData[] };
    expect(folderData.assets.map((a) => a.id)).toEqual([inFolder.data!.id]);
    expect(folderData.assets[0]?.folderName).toBeTruthy();

    // Pagination: page 1 and 2 of size 1 are disjoint and total is stable.
    const page1 = await callTool('list_media', { mimeType: 'image/png', page: 1, pageSize: 1 });
    const page2 = await callTool('list_media', { mimeType: 'image/png', page: 2, pageSize: 1 });
    const p1 = (page1.envelope?.structuredContent?.data as { assets: ToolData[]; pagination: { total: number } });
    const p2 = (page2.envelope?.structuredContent?.data as { assets: ToolData[]; pagination: { total: number } });
    expect(p1.pagination.total).toBe(p2.pagination.total);
    expect(p1.assets).toHaveLength(1);
    expect(p2.assets).toHaveLength(1);
    expect(p1.assets[0]?.id).not.toBe(p2.assets[0]?.id);

    // Search by original filename fragment.
    const alphaName = (inFolder.data!.originalFilename as string).replace('.png', '');
    const searched = await callTool('search_media', { query: alphaName });
    const searchedData = searched.envelope?.structuredContent?.data as { assets: ToolData[] };
    expect(searchedData.assets.some((a) => a.id === inFolder.data!.id)).toBe(true);

    // Folder tree + folder inspection.
    const tree = await callTool('list_media_folders', {});
    const treeData = tree.envelope?.structuredContent?.data as { folders: ToolData[]; folderCount: number };
    expect(treeData.folderCount).toBeGreaterThanOrEqual(1);
    expect(JSON.stringify(treeData)).toContain(folderId);

    const inspectedFolder = await callTool('get_media_folder', { folderId });
    const folderDetail = inspectedFolder.envelope?.structuredContent?.data as ToolData;
    expect(folderDetail.assetCount).toBe(1);

    // Single-file inspection incl. dimensions; invalid id -> NOT_FOUND.
    const inspected = await callTool('get_media', { mediaId: inFolder.data!.id });
    const mediaDetail = inspected.envelope?.structuredContent?.data as { asset: ToolData };
    expect(mediaDetail.asset.filename).toBe(inFolder.data!.filename);
    expect(mediaDetail.asset.width).toBe(1);
    expect(mediaDetail.asset.height).toBe(1);
    expect(JSON.stringify(mediaDetail)).not.toContain('storageKey');

    const missing = await callTool('get_media', { mediaId: 'does-not-exist' });
    expect((missing.envelope?.structuredContent as { error?: { code: string } }).error?.code).toBe('NOT_FOUND');
    const missingFolder = await callTool('get_media_folder', { folderId: 'does-not-exist' });
    expect((missingFolder.envelope?.structuredContent as { error?: { code: string } }).error?.code).toBe('NOT_FOUND');

    void atRoot;
  });

  it('view_media returns real image content for images and an explained URL fallback otherwise', async () => {
    const uploaded = await uploadViaMcp(`${unique('ViewMe')}.png`, MEDIA_PNG_1X1);
    expect(uploaded.success).toBe(true);

    const viewed = await callTool('view_media', { mediaId: uploaded.data!.id });
    const result = (viewed.body as { result?: { content?: Array<{ type: string; data?: string; mimeType?: string }> } }).result;
    const imageBlock = result?.content?.find((c) => c.type === 'image');
    expect(imageBlock?.mimeType).toBe('image/png');
    expect(Buffer.from(imageBlock!.data!, 'base64').equals(MEDIA_PNG_1X1)).toBe(true);

    const textUpload = await uploadViaMcp(`${unique('ViewText')}.txt`, Buffer.from('plain text body', 'utf8'), {
      mimeType: 'text/plain',
    });
    expect(textUpload.success).toBe(true);
    const viewedText = await callTool('view_media', { mediaId: textUpload.data!.id });
    const textData = viewedText.envelope?.structuredContent?.data as { imageContent: unknown; limitation?: string; asset: ToolData };
    expect(textData.imageContent).toBeNull();
    expect(textData.limitation).toContain('not an image');
    expect(textData.asset.url).toBeTruthy();
  });
});

describe('media binary upload integrity', () => {
  it('stores the exact uploaded bytes through the configured storage provider', async () => {
    const payload = sizedPng(3, 5);
    const uploaded = await uploadViaMcp(`${unique('Bytes')}.png`, payload, { mimeType: 'image/png' });
    expect(uploaded.success).toBe(true);
    expect(uploaded.data!.width).toBe(3);
    expect(uploaded.data!.height).toBe(5);
    expect(uploaded.data!.deduplicated).toBe(false);

    const row = await prisma.mediaAsset.findUniqueOrThrow({ where: { id: uploaded.data!.id as string } });
    const context = await getMediaContext();
    const read = await context.provider.get(row.storageKey);
    const chunks: Buffer[] = [];
    for await (const chunk of read.body) chunks.push(Buffer.from(chunk as Uint8Array));
    expect(Buffer.concat(chunks).equals(payload)).toBe(true);
    expect(row.sizeBytes).toBe(payload.byteLength);
    expect(row.mimeType).toBe('image/png');
    expect(row.checksum).toHaveLength(64);
  });

  it('corrects a wrong declared MIME type from content sniffing and warns', async () => {
    const uploaded = await uploadViaMcp(`${unique('Mislabelled')}.png`, MEDIA_PNG_1X1, { mimeType: 'image/jpeg' });
    expect(uploaded.success).toBe(true);
    expect(uploaded.data!.mimeType).toBe('image/png');
    expect(uploaded.data!.warnings as string[]).toHaveLength(1);
  });

  it('is retry-safe: the same file re-uploaded returns the existing asset, not a duplicate', async () => {
    const name = `${unique('Retry')}.png`;
    const first = await uploadViaMcp(name, MEDIA_PNG_1X1);
    const second = await uploadViaMcp(name, MEDIA_PNG_1X1);
    expect(first.success).toBe(true);
    expect(second.success).toBe(true);
    expect(second.data!.id).toBe(first.data!.id);
    expect(second.data!.deduplicated).toBe(true);
    expect(await prisma.mediaAsset.count()).toBe(1);

    // Same bytes under a different name remain a legitimate separate file.
    const third = await uploadViaMcp(`${unique('RetryOther')}.png`, MEDIA_PNG_1X1);
    expect(third.success).toBe(true);
    expect(third.data!.id).not.toBe(first.data!.id);
    expect(await prisma.mediaAsset.count()).toBe(2);
  });

  it('batch upload reports per-file outcomes and keeps the successes', async () => {
    const good1 = `${unique('BatchA')}.png`;
    const good2 = `${unique('BatchB')}.png`;
    const res = await callTool('upload_media_batch', {
      files: [
        { filename: good1, contentBase64: MEDIA_PNG_1X1.toString('base64') },
        { filename: `${unique('BatchBad')}.png`, contentBase64: Buffer.from('not a png at all........').toString('base64') },
        { filename: good2, contentBase64: MEDIA_PNG_1X1.toString('base64') },
      ],
    });
    const data = res.envelope?.structuredContent?.data as {
      succeeded: number; failed: number;
      results: Array<{ filename: string; success: boolean; error?: { code: string } }>;
    };
    expect(data.succeeded).toBe(2);
    expect(data.failed).toBe(1);
    expect(data.results[1]?.success).toBe(false);
    expect(data.results[1]?.error?.code).toBeTruthy();
    expect(await prisma.mediaAsset.count()).toBe(2);
  });

  it('cleans up the stored object when the database insert fails (no orphans)', async () => {
    const marker = unique('OrphanCheck');
    const context = await getMediaContext();
    const before = (await context.provider.listPrefix('')).map((e) => e.key);

    const txSpy = vi.spyOn(dbPrisma, '$transaction').mockImplementation(
      (async (fn: (tx: never) => Promise<unknown>) => fn(dbPrisma as never)) as never,
    );
    const createSpy = vi.spyOn(dbPrisma.mediaAsset, 'create').mockRejectedValue(new Error('forced insert failure'));
    try {
      const uploaded = await uploadViaMcp(`${marker}.png`, MEDIA_PNG_1X1);
      expect(uploaded.success).not.toBe(true);
    } finally {
      txSpy.mockRestore();
      createSpy.mockRestore();
    }

    expect(await prisma.mediaAsset.count()).toBe(0);
    const after = (await context.provider.listPrefix('')).map((e) => e.key);
    expect(after.filter((key) => key.includes(marker))).toEqual([]);
    expect(after).toEqual(expect.arrayContaining(before));
  });

  it('uploaded media feeds the product-media proposal flow without changing the product', async () => {
    const uploaded = await uploadViaMcp(`${unique('ProductImg')}.png`, MEDIA_PNG_1X1);
    expect(uploaded.success).toBe(true);
    const url = uploaded.data!.url as string;

    const prepared = await callTool('prepare_product_media_update', {
      productId,
      images: [{ url, alt: 'Uploaded through MCP media tools' }],
    });
    const preparedData = prepared.envelope?.structuredContent?.data as { reference: string };
    expect(preparedData.reference).toBeTruthy();

    // Upload + proposal alone never modify the product.
    const product = await prisma.product.findUniqueOrThrow({
      where: { id: productId },
      select: { primaryImage: true },
    });
    expect(product.primaryImage).toBeNull();

    // Only the human approval path applies it.
    await approveApprovalRequest(approver, { reference: preparedData.reference });
    const applied = await applyApprovalRequest(approver, { reference: preparedData.reference });
    expect(applied.outcomes[0]?.status).toBe('APPLIED');
    const productAfter = await prisma.product.findUniqueOrThrow({
      where: { id: productId },
      select: { primaryImage: true, images: true },
    });
    // The proposal carried gallery images; the uploaded file's URL is now
    // referenced by the product (primaryImage stays untouched because the
    // proposal only set the gallery).
    expect(JSON.stringify(productAfter.images)).toContain(uploaded.data!.filename as string);
    expect(productAfter.primaryImage).toBeNull();
  });
});

describe('granular MCP media permissions', () => {
  it('parses BMS_AGENT_MEDIA_PERMISSIONS conservatively (read helper, never delete-class keys)', () => {
    expect(agentMediaPermissionsFromEnv({} as unknown as NodeJS.ProcessEnv))
      .toEqual(['media.read', 'media.write', 'media.rename', 'media.move', 'media.folder_manage']);
    expect(agentMediaPermissionsFromEnv({ BMS_AGENT_MEDIA_PERMISSIONS: 'media.rename' } as unknown as NodeJS.ProcessEnv))
      .toEqual(['media.read', 'media.rename']);
    // Legacy umbrella expands to the three granular organize grants.
    expect(agentMediaPermissionsFromEnv({ BMS_AGENT_MEDIA_PERMISSIONS: 'media.edit' } as unknown as NodeJS.ProcessEnv))
      .toEqual(['media.read', 'media.rename', 'media.move', 'media.folder_manage']);
    expect(agentMediaPermissionsFromEnv({ BMS_AGENT_MEDIA_PERMISSIONS: 'media.write' } as unknown as NodeJS.ProcessEnv))
      .toEqual(['media.read', 'media.write']);
    expect(agentMediaPermissionsFromEnv({ BMS_AGENT_MEDIA_PERMISSIONS: 'media.delete,media.read' } as unknown as NodeJS.ProcessEnv))
      .toEqual(['media.read']);
    expect(agentMediaPermissionsFromEnv({ BMS_AGENT_MEDIA_PERMISSIONS: '' } as unknown as NodeJS.ProcessEnv)).toEqual([]);
    expect(agentMediaPermissionsFromEnv({ BMS_AGENT_MEDIA_PERMISSIONS: 'media.settings.manage,media.permanent_delete' } as unknown as NodeJS.ProcessEnv))
      .toEqual([]);
  });

  async function clientWithMediaPermissions(permissions: string[]) {
    const actor = createAgentActor();
    const set = new Set(permissions) as typeof actor.globalPermissions;
    actor.globalPermissions = set;
    actor.globalDirectPermissions = set;
    const server = buildMcpServer({ actor, correlationId: 'perm-test' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'perm-test', version: '1.0.0' });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    return client;
  }

  type ClientResult = { isError?: boolean; structuredContent?: { success: boolean; error?: { code: string } } };
  const callAs = async (permissions: string[], name: string, args: Record<string, unknown>) => {
    const client = await clientWithMediaPermissions(permissions);
    const result = (await client.callTool({ name, arguments: args })) as unknown as ClientResult;
    await client.close().catch(() => undefined);
    return result;
  };

  it('view-only actor can browse but cannot upload, create folders, or move', async () => {
    const perms = ['media.read'];
    const listed = await callAs(perms, 'list_media', {});
    expect(listed.structuredContent?.success).toBe(true);

    const upload = await callAs(perms, 'upload_media', {
      filename: 'denied.png',
      contentBase64: MEDIA_PNG_1X1.toString('base64'),
    });
    expect(upload.isError).toBe(true);
    expect(upload.structuredContent?.error?.code).toBe('FORBIDDEN');
    expect(await prisma.mediaAsset.count()).toBe(0);

    const folder = await callAs(perms, 'create_media_folder', { name: 'DeniedFolder' });
    expect(folder.structuredContent?.error?.code).toBe('FORBIDDEN');

    const move = await callAs(perms, 'move_media', { assetIds: ['whatever'] });
    expect(move.structuredContent?.error?.code).toBe('FORBIDDEN');
  });

  it('upload actor can upload but folder management is not implied', async () => {
    const perms = ['media.read', 'media.write'];
    const upload = await callAs(perms, 'upload_media', {
      filename: `${unique('UpOnly')}.png`,
      contentBase64: MEDIA_PNG_1X1.toString('base64'),
    });
    expect(upload.structuredContent?.success).toBe(true);

    const folder = await callAs(perms, 'create_media_folder', { name: 'NotImplicit' });
    expect(folder.structuredContent?.error?.code).toBe('FORBIDDEN');

    const move = await callAs(perms, 'move_media', { assetIds: ['whatever'] });
    expect(move.structuredContent?.error?.code).toBe('FORBIDDEN');
  });

  it('folder-management actor can create and rename folders, but cannot upload, rename files, or move', async () => {
    const perms = ['media.read', 'media.folder_manage'];
    const folder = await callAs(perms, 'create_media_folder', { name: unique('MgmtFolder') });
    expect(folder.structuredContent?.success).toBe(true);

    const upload = await callAs(perms, 'upload_media', {
      filename: 'denied2.png',
      contentBase64: MEDIA_PNG_1X1.toString('base64'),
    });
    expect(upload.structuredContent?.error?.code).toBe('FORBIDDEN');
    expect(await prisma.mediaAsset.count()).toBe(0);

    const rename = await callAs(perms, 'rename_media', { mediaId: 'whatever', newFilename: 'x.png' });
    expect(rename.structuredContent?.error?.code).toBe('FORBIDDEN');
    const move = await callAs(perms, 'move_media', { assetIds: ['whatever'] });
    expect(move.structuredContent?.error?.code).toBe('FORBIDDEN');
  });

  it('rename and move permissions are independent of each other and of upload', async () => {
    // Seed one asset as the full-access default actor, then exercise
    // subset actors against it.
    const seeded = await uploadViaMcp(`${unique('RenameSeed')}.png`, MEDIA_PNG_1X1);
    expect(seeded.success).toBe(true);
    const mediaId = seeded.data!.id as string;

    const renameOnly = ['media.read', 'media.rename'];
    const renamed = await callAs(renameOnly, 'rename_media', {
      mediaId,
      newFilename: `${unique('RenamedByRenameOnly')}.png`,
    });
    expect(renamed.structuredContent?.success).toBe(true);
    const moveDenied = await callAs(renameOnly, 'move_media', { assetIds: [mediaId] });
    expect(moveDenied.structuredContent?.error?.code).toBe('FORBIDDEN');
    const uploadDenied = await callAs(renameOnly, 'upload_media', {
      filename: 'denied3.png',
      contentBase64: MEDIA_PNG_1X1.toString('base64'),
    });
    expect(uploadDenied.structuredContent?.error?.code).toBe('FORBIDDEN');

    const moveOnly = ['media.read', 'media.move'];
    const renameDenied = await callAs(moveOnly, 'rename_media', { mediaId, newFilename: 'nope.png' });
    expect(renameDenied.structuredContent?.error?.code).toBe('FORBIDDEN');
    const moved = await callAs(moveOnly, 'move_media', { assetIds: [mediaId], folderId: null });
    expect(moved.structuredContent?.success).toBe(true);
  });

  it('actor without media permissions is denied browsing and product-image search', async () => {
    const listed = await callAs([], 'list_media', {});
    expect(listed.structuredContent?.error?.code).toBe('FORBIDDEN');

    const searched = await callAs([], 'search_product_images', { query: 'shoe' });
    expect(searched.structuredContent?.error?.code).toBe('FORBIDDEN');
  });
});

// ---------------------------------------------------------------------------
// Media rename operations (files + folders) through the Media Manager.
// ---------------------------------------------------------------------------

describe('media rename operations', () => {
  it('renames a file: metadata, storage object and bytes stay consistent', async () => {
    const uploaded = await uploadViaMcp(`${unique('Before')}.png`, MEDIA_PNG_1X1);
    expect(uploaded.success).toBe(true);
    const mediaId = uploaded.data!.id as string;
    const before = await prisma.mediaAsset.findUniqueOrThrow({ where: { id: mediaId } });

    const newFilename = `${unique('After')}.png`;
    const renamed = await callTool('rename_media', { mediaId, newFilename });
    const data = renamed.envelope?.structuredContent?.data as ToolData;
    expect(renamed.envelope?.structuredContent?.success).toBe(true);
    expect(data.filename).toBe(newFilename);
    expect(data.id).toBe(mediaId);

    const after = await prisma.mediaAsset.findUniqueOrThrow({ where: { id: mediaId } });
    expect(after.storageKey).not.toBe(before.storageKey);
    expect(after.storageKey.endsWith(newFilename)).toBe(true);

    const context = await getMediaContext();
    expect(await context.provider.exists(before.storageKey)).toBe(false);
    const read = await context.provider.get(after.storageKey);
    const chunks: Buffer[] = [];
    for await (const chunk of read.body) chunks.push(Buffer.from(chunk as Uint8Array));
    expect(Buffer.concat(chunks).equals(MEDIA_PNG_1X1)).toBe(true);
  });

  it('rejects duplicate filenames and file-type-changing renames', async () => {
    const a = await uploadViaMcp(`${unique('DupA')}.png`, MEDIA_PNG_1X1);
    const b = await uploadViaMcp(`${unique('DupB')}.png`, MEDIA_PNG_1X1);
    expect(a.success && b.success).toBe(true);

    const dup = await callTool('rename_media', {
      mediaId: b.data!.id as string,
      newFilename: a.data!.filename as string,
    });
    const dupEnv = dup.envelope?.structuredContent as { success: boolean; error?: { code: string } };
    expect(dupEnv.success).toBe(false);
    expect(dupEnv.error?.code).toBe('CONFLICT');

    const typeChange = await callTool('rename_media', {
      mediaId: a.data!.id as string,
      newFilename: `${unique('TypeChange')}.jpg`,
    });
    const tcEnv = typeChange.envelope?.structuredContent as { success: boolean; error?: { code: string } };
    expect(tcEnv.success).toBe(false);
    expect(tcEnv.error?.code).toBe('VALIDATION_ERROR');

    const missing = await callTool('rename_media', { mediaId: 'does-not-exist', newFilename: 'x.png' });
    expect((missing.envelope?.structuredContent as { error?: { code: string } }).error?.code).toBe('NOT_FOUND');
  });

  it('renames a folder: id preserved, subtree paths and member URLs follow', async () => {
    const folderRes = await callTool('create_media_folder', { name: unique('OldName') });
    const folderId = (folderRes.envelope?.structuredContent?.data as ToolData).id as string;
    const uploaded = await uploadViaMcp(`${unique('Inside')}.png`, MEDIA_PNG_1X1, { folderId });
    expect(uploaded.success).toBe(true);

    const newName = unique('NewName');
    const renamed = await callTool('rename_folder', { folderId, newName });
    const data = renamed.envelope?.structuredContent?.data as ToolData;
    expect(data.id).toBe(folderId);
    expect(data.name).toBe(newName);
    expect(data.path).toBe(newName);

    const asset = await prisma.mediaAsset.findUniqueOrThrow({ where: { id: uploaded.data!.id as string } });
    expect(asset.storageKey.startsWith(`${newName}/`)).toBe(true);
    const inspected = await callTool('get_media', { mediaId: asset.id });
    const inspectedData = inspected.envelope?.structuredContent?.data as { asset: ToolData; folderPath: string };
    expect(inspectedData.folderPath).toBe(newName);
  });

  it('rejects folder renames that collide with a sibling', async () => {
    const first = await callTool('create_media_folder', { name: unique('SiblingA') });
    const second = await callTool('create_media_folder', { name: unique('SiblingB') });
    const firstData = first.envelope?.structuredContent?.data as ToolData;
    const secondData = second.envelope?.structuredContent?.data as ToolData;

    const renamed = await callTool('rename_folder', {
      folderId: secondData.id as string,
      newName: firstData.name as string,
    });
    const env = renamed.envelope?.structuredContent as { success: boolean; error?: { code: string } };
    expect(env.success).toBe(false);
    expect(['CONFLICT', 'VALIDATION_ERROR']).toContain(env.error?.code);
  });
});

// ---------------------------------------------------------------------------
// media_batch — multiple operations, dependencies, per-op permissions.
// ---------------------------------------------------------------------------

describe('media_batch operations', () => {
  const pngB64 = MEDIA_PNG_1X1.toString('base64');
  type BatchOpResult = {
    operation_id: string; type: string; status: string;
    data?: Record<string, unknown>; error?: { code: string; message: string };
  };
  type BatchEnvelope = {
    success: boolean;
    data?: { status: string; total: number; succeeded: number; failed: number; results: BatchOpResult[] };
    error?: { code: string; message: string };
  };

  const up = (id: string, filename: string, extra: Record<string, unknown> = {}) => ({
    operation_id: id,
    type: 'upload_media',
    arguments: { filename, contentBase64: pngB64, ...extra },
  });
  const badUp = (id: string, filename: string) => ({
    operation_id: id,
    type: 'upload_media',
    arguments: { filename, contentBase64: Buffer.from('this is not an image file....').toString('base64') },
  });

  async function batchCall(operations: unknown[], stopOnError?: boolean): Promise<BatchEnvelope> {
    const res = await callTool('media_batch', {
      operations,
      ...(stopOnError !== undefined ? { stop_on_error: stopOnError } : {}),
    });
    return res.envelope?.structuredContent as BatchEnvelope;
  }
  const opData = (env: BatchEnvelope, id: string) =>
    (env.data?.results.find((r) => r.operation_id === id)?.data ?? {}) as Record<string, unknown>;
  const opResult = (env: BatchEnvelope, id: string) => env.data?.results.find((r) => r.operation_id === id);

  it('runs multiple read operations in one call', async () => {
    await uploadViaMcp(`${unique('BatchRead')}.png`, MEDIA_PNG_1X1);
    const env = await batchCall([
      { operation_id: 'folders', type: 'list_media_folders', arguments: {} },
      { operation_id: 'list', type: 'list_media', arguments: { pageSize: 5 } },
      { operation_id: 'search', type: 'search_media', arguments: { query: 'zzz-no-match' } },
    ]);
    expect(env.data?.status).toBe('success');
    expect(env.data?.succeeded).toBe(3);
  });

  it('uploads multiple files in one call with byte integrity', async () => {
    const env = await batchCall([
      up('a', `${unique('MultiA')}.png`),
      up('b', `${unique('MultiB')}.png`),
    ]);
    expect(env.data?.status).toBe('success');
    expect(await prisma.mediaAsset.count()).toBe(2);

    const row = await prisma.mediaAsset.findUniqueOrThrow({ where: { id: opData(env, 'a').id as string } });
    const context = await getMediaContext();
    const read = await context.provider.get(row.storageKey);
    const chunks: Buffer[] = [];
    for await (const chunk of read.body) chunks.push(Buffer.from(chunk as Uint8Array));
    expect(Buffer.concat(chunks).equals(MEDIA_PNG_1X1)).toBe(true);
  });

  it('end-to-end: create folder -> upload into it -> rename -> inspect, in one call', async () => {
    const folderName = unique('BatchFolder');
    const renamedTo = `${unique('BatchRenamed')}.png`;
    const env = await batchCall([
      { operation_id: 'mk', type: 'create_media_folder', arguments: { name: folderName } },
      up('up', `${unique('BatchUp')}.png`, { folderId: '$mk.id' }),
      { operation_id: 'ren', type: 'rename_media', arguments: { mediaId: '$up.id', newFilename: renamedTo } },
      { operation_id: 'insp', type: 'get_media', arguments: { mediaId: '$up.id' } },
    ]);
    expect(env.data?.status).toBe('success');
    expect(env.data?.succeeded).toBe(4);

    const insp = opData(env, 'insp');
    const asset = insp.asset as Record<string, unknown>;
    expect(asset.filename).toBe(renamedTo);
    expect(asset.folderId).toBe(opData(env, 'mk').id);
  });

  it('supports upload followed by move within one call', async () => {
    const env = await batchCall([
      { operation_id: 'mk', type: 'create_media_folder', arguments: { name: unique('MoveDest') } },
      up('up', `${unique('ToMove')}.png`),
      { operation_id: 'mv', type: 'move_media', arguments: { mediaId: '$up.id', folderId: '$mk.id' } },
    ]);
    expect(env.data?.status).toBe('success');
    const row = await prisma.mediaAsset.findUniqueOrThrow({ where: { id: opData(env, 'up').id as string } });
    expect(row.folderId).toBe(opData(env, 'mk').id);
    const moved = opData(env, 'mv').moved as Array<Record<string, unknown>>;
    expect(moved[0]?.folderId).toBe(opData(env, 'mk').id);
  });

  it('reports partial success for independent operations with one failure', async () => {
    const env = await batchCall([
      up('g1', `${unique('OkOne')}.png`),
      badUp('bad', `${unique('BadOne')}.png`),
      up('g2', `${unique('OkTwo')}.png`),
    ]);
    expect(env.data?.status).toBe('partial_success');
    expect(env.data?.succeeded).toBe(2);
    expect(env.data?.failed).toBe(1);
    expect(opResult(env, 'bad')?.error?.code).toBeTruthy();
    expect(await prisma.mediaAsset.count()).toBe(2);
  });

  it('stop_on_error=true stops subsequent operations', async () => {
    const env = await batchCall([badUp('bad', `${unique('StopBad')}.png`), up('later', `${unique('StopLater')}.png`)], true);
    expect(env.data?.status).toBe('failed');
    expect(opResult(env, 'later')?.status).toBe('skipped');
    expect(opResult(env, 'later')?.error?.code).toBe('SKIPPED');
    expect(await prisma.mediaAsset.count()).toBe(0);
  });

  it('stop_on_error=false skips dependents of failed operations but runs independents', async () => {
    const env = await batchCall([
      badUp('bad', `${unique('DepBad')}.png`),
      { operation_id: 'ren', type: 'rename_media', arguments: { mediaId: '$bad.id', newFilename: 'never.png' } },
      up('good', `${unique('DepGood')}.png`),
    ]);
    expect(env.data?.status).toBe('partial_success');
    expect(opResult(env, 'ren')?.status).toBe('skipped');
    expect(opResult(env, 'ren')?.error?.code).toBe('DEPENDENCY_FAILED');
    expect(opResult(env, 'good')?.status).toBe('success');
    expect(await prisma.mediaAsset.count()).toBe(1);
  });

  it('honours explicit depends_on even without a $-reference', async () => {
    const env = await batchCall([
      badUp('bad', `${unique('DepOnly')}.png`),
      { operation_id: 'list', type: 'list_media', arguments: { pageSize: 5 }, depends_on: ['bad'] },
    ]);
    expect(opResult(env, 'list')?.status).toBe('skipped');
    expect(opResult(env, 'list')?.error?.code).toBe('DEPENDENCY_FAILED');
  });

  it('rejects invalid references before executing anything', async () => {
    const unknown = await batchCall([
      up('first', `${unique('RefFirst')}.png`),
      { operation_id: 'insp', type: 'get_media', arguments: { mediaId: '$nope.id' } },
    ]);
    expect(unknown.success).toBe(false);
    expect(unknown.error?.code).toBe('VALIDATION_ERROR');
    expect(await prisma.mediaAsset.count()).toBe(0);

    const forward = await batchCall([
      { operation_id: 'early', type: 'get_media', arguments: { mediaId: '$late.id' } },
      up('late', `${unique('RefLate')}.png`),
    ]);
    expect(forward.success).toBe(false);
    expect(await prisma.mediaAsset.count()).toBe(0);
  });

  it('rejects duplicate operation ids before executing anything', async () => {
    const env = await batchCall([up('dup', `${unique('DupOne')}.png`), up('dup', `${unique('DupTwo')}.png`) ]);
    expect(env.success).toBe(false);
    expect(env.error?.code).toBe('VALIDATION_ERROR');
    expect(await prisma.mediaAsset.count()).toBe(0);
  });

  it('enforces permissions per operation inside a batch', async () => {
    const actor = createAgentActor();
    const set = new Set(['media.read', 'media.write']) as typeof actor.globalPermissions;
    actor.globalPermissions = set;
    actor.globalDirectPermissions = set;
    const server = buildMcpServer({ actor, correlationId: 'batch-perm' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'batch-perm', version: '1.0.0' });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    const originalName = `${unique('BatchPerm')}.png`;
    const result = (await client.callTool({
      name: 'media_batch',
      arguments: {
        operations: [
          up('up', originalName),
          { operation_id: 'ren', type: 'rename_media', arguments: { mediaId: '$up.id', newFilename: 'denied.png' } },
        ],
      },
    })) as unknown as { structuredContent?: BatchEnvelope };
    await client.close().catch(() => undefined);

    const env = result.structuredContent!;
    expect(env.data?.status).toBe('partial_success');
    expect(opResult(env, 'up')?.status).toBe('success');
    expect(opResult(env, 'ren')?.status).toBe('failed');
    expect(opResult(env, 'ren')?.error?.code).toBe('FORBIDDEN');
    const row = await prisma.mediaAsset.findFirstOrThrow();
    expect(row.originalFilename).toBe(originalName);
  });

  it('is retry-safe: re-running the same upload batch returns the deduplicated asset', async () => {
    const name = `${unique('BatchRetry')}.png`;
    const first = await batchCall([up('up', name)]);
    const second = await batchCall([up('up', name)]);
    expect(first.data?.status).toBe('success');
    expect(second.data?.status).toBe('success');
    expect(opData(second, 'up').deduplicated).toBe(true);
    expect(opData(second, 'up').id).toBe(opData(first, 'up').id);
    expect(await prisma.mediaAsset.count()).toBe(1);
  });

  it('partial storage failure: failed upload cleans up, earlier successes stand', async () => {
    const markerA = unique('PartialA');
    const markerB = unique('PartialB');
    const context = await getMediaContext();

    const txSpy = vi.spyOn(dbPrisma, '$transaction').mockImplementation(
      (async (fn: (tx: never) => Promise<unknown>) => fn(dbPrisma as never)) as never,
    );
    const originalCreate = dbPrisma.mediaAsset.create.bind(dbPrisma.mediaAsset);
    let createCalls = 0;
    const createSpy = vi.spyOn(dbPrisma.mediaAsset, 'create').mockImplementation((async (...args: unknown[]) => {
      createCalls += 1;
      if (createCalls >= 2) throw new Error('forced insert failure');
      return (originalCreate as (...a: unknown[]) => Promise<unknown>)(...args);
    }) as never);
    let env: BatchEnvelope;
    try {
      env = await batchCall([up('a', `${markerA}.png`), up('b', `${markerB}.png`)]);
    } finally {
      txSpy.mockRestore();
      createSpy.mockRestore();
    }

    expect(env!.data?.status).toBe('partial_success');
    expect(opResult(env!, 'a')?.status).toBe('success');
    expect(opResult(env!, 'b')?.status).toBe('failed');
    expect(await prisma.mediaAsset.count()).toBe(1);
    const keys = (await context.provider.listPrefix('')).map((e) => e.key);
    expect(keys.filter((k) => k.includes(markerB))).toEqual([]);
    expect(keys.some((k) => k.includes(markerA))).toBe(true);
  });
});
