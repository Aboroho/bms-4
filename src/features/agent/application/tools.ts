import { getProductDetail, listProductGrid } from '@/features/catalogue/server';
import {
  createApprovalRequest,
  createApprovalRequestSchema,
  getApprovalRequest,
} from '@/features/approvals/server';
import { getCustomer, listCustomers } from '@/features/customers/server';
import { getVariantRackDetails, listMovements } from '@/features/inventory/server';
import {
  createMediaFolder,
  getMediaContext,
  importAssetFromUrl,
  moveMediaAssets,
  searchMedia,
  toAssetDto,
  uploadAssetBuffer,
} from '@/features/media/server';
import { getOrderDetail, getOrderDetailByCode, listOrders } from '@/features/orders/server';
import { getProductPurchaseHistory, getPurchaseDetail, listPurchases } from '@/features/purchases/server';
import {
  getRegionalProductDemand,
  salesByChannel,
  salesByProduct,
  type ReportFilters,
  type ReportRange,
} from '@/features/reports/server';
import { getProductInventoryView } from '@/features/stock/server';
import { prisma } from '@/lib/db';
import { businessDateKey } from '@/lib/dates';
import { NotFoundError, ValidationError } from '@/lib/errors';
import { searchExternalProductImages } from '../infrastructure/image-search';
import { createAllStoreAgentActor, type McpActorContext } from './auth';
import { McpToolError } from './errors';

/**
 * MCP tool services (single-admin agent model).
 *
 * Authorization layers, all enforced server-side on every call:
 *  1. service API key (auth.ts),
 *  2. the central tool→capability map checked in mcp-server.ts `wrap()`,
 *  3. the synthetic agent actor's own permissions inside BMS services.
 *
 * Reads are ALL-STORE: filters are passed explicitly (never derived from a
 * staff user's store assignments), and inventory visibility uses an actor
 * whose roles cover every store (including inactive ones, for historical
 * reads). Writes are limited to (a) approval proposals for permitted
 * product/variant catalogue fields and (b) the narrow media
 * library operations. The agent can never approve or execute proposals —
 * decisions happen in the BMS approval interface by an authenticated
 * administrator. No business table is mutated directly here; everything
 * delegates to existing feature application services.
 */

type RangeInput = { from?: string; to?: string };

function dateRange(input: RangeInput): ReportRange {
  const to = input.to ?? businessDateKey(new Date());
  let from = input.from;
  if (!from) {
    const end = new Date(`${to}T00:00:00Z`);
    end.setUTCDate(end.getUTCDate() - 29);
    from = end.toISOString().slice(0, 10);
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) {
    throw new ValidationError('Dates must use YYYY-MM-DD format.');
  }
  if (from > to) throw new ValidationError('The start date must be on or before the end date.');
  const days = Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1;
  if (days > 366) throw new ValidationError('The date range may span at most 366 days per call.');
  return { from, to };
}

/** Explicit report filters: all stores unless the caller narrows by store. */
function allStoreFilters(input: { storeId?: string | null; channel?: string | null; categoryId?: string | null }): ReportFilters {
  return {
    storeIds: input.storeId ? [input.storeId] : undefined,
    channel: input.channel ?? undefined,
    categoryId: input.categoryId ?? undefined,
  };
}

function pageParams(input: { page?: number; pageSize?: number }, defaultSize = 20, maxSize = 50) {
  return {
    page: Math.max(1, input.page ?? 1),
    pageSize: Math.min(Math.max(1, input.pageSize ?? defaultSize), maxSize),
  };
}

function iso(value: unknown): string | null {
  if (value instanceof Date) return value.toISOString();
  return typeof value === 'string' ? value : null;
}

function money(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  const n = typeof value === 'object' && value !== null && 'toFixed' in value ? Number(value) : Number(value);
  return Number.isFinite(n) ? n.toFixed(2) : String(value);
}

/**
 * Exact SKU resolution — never a fuzzy first hit.
 * Matches exact base SKU or exact variant SKU (case-insensitive).
 * Throws NOT_FOUND when nothing matches exactly, and VALIDATION_ERROR
 * when the SKU belongs to more than one product (ambiguous).
 */
export async function resolveExactProductSku(sku: string): Promise<{
  productId: string;
  variantId: string | null;
  matched: 'BASE_SKU' | 'VARIANT_SKU';
}> {
  const wanted = sku.trim();
  if (!wanted) throw new McpToolError('VALIDATION_ERROR', 'A non-empty SKU is required.');
  const [bases, variants] = await Promise.all([
    prisma.product.findMany({
      where: { baseSku: { equals: wanted, mode: 'insensitive' } },
      select: { id: true },
    }),
    prisma.productVariant.findMany({
      where: { sku: { equals: wanted, mode: 'insensitive' } },
      select: { id: true, productId: true },
    }),
  ]);
  const productIds = new Set<string>([
    ...bases.map((b) => b.id),
    ...variants.map((v) => v.productId),
  ]);
  if (productIds.size === 0) {
    throw new McpToolError('NOT_FOUND', `No product or variant has the exact SKU "${wanted}".`, 404);
  }
  if (productIds.size > 1) {
    throw new McpToolError(
      'VALIDATION_ERROR',
      `SKU "${wanted}" is ambiguous: it matches ${productIds.size} different products. Refine the SKU or use a productId.`,
    );
  }
  const productId = [...productIds][0]!;
  const variant = variants.find((v) => v.productId === productId);
  return {
    productId,
    variantId: variant?.id ?? null,
    matched: variant ? 'VARIANT_SKU' : 'BASE_SKU',
  };
}

// ---------------------------------------------------------------------------
// Products (all-store reads; pricing + cost included for the administrator)
// ---------------------------------------------------------------------------

export async function searchProducts(
  ctx: McpActorContext,
  input: { query?: string; categoryId?: string; status?: 'ACTIVE' | 'INACTIVE' | 'ARCHIVED'; page?: number; pageSize?: number },
) {
  const { page, pageSize } = pageParams(input);
  const grid = await listProductGrid({
    q: input.query?.trim() || undefined,
    status: input.status ?? 'ACTIVE',
    categoryId: input.categoryId || undefined,
    page,
    pageSize,
  });
  return {
    products: grid.rows.map((row) => ({
      id: row.id,
      title: row.title,
      baseSku: row.baseSku,
      status: row.status,
      categoryName: row.categoryName,
      brandName: row.brandName,
      primaryImageUrl: row.primaryImage,
      price: row.price ?? null,
      priceRange: row.priceRange ?? null,
    })),
    total: grid.total,
    counts: grid.counts,
  };
}

export async function getProduct(ctx: McpActorContext, input: { productId: string }) {
  const product = await getProductDetail(input.productId, ctx.actor);
  return {
    id: product.id,
    title: product.title,
    slug: product.slug,
    baseSku: product.baseSku,
    productType: product.productType,
    status: product.status,
    version: product.version,
    category: product.category ? { id: product.category.id, name: product.category.name } : null,
    brand: product.brand,
    sellingPrice: money(product.sellingPrice),
    discountPrice: money(product.discountPrice),
    primaryImage: product.primaryImage,
    images: product.images.map((image) => ({ url: image.url, alt: image.alt, position: image.position })),
    shortDescription: product.shortDescription,
    description: product.description,
    seoTitle: product.seoTitle,
    seoDescription: product.seoDescription,
    socialTitle: product.socialTitle,
    socialDescription: product.socialDescription,
    socialImage: product.socialImage,
    specifications: product.specifications.map((s) => ({ label: s.label, value: s.value })),
    tags: product.tags.map((t) => t.label),
    variants: product.variants.map((variant) => ({
      id: variant.id,
      sku: variant.sku,
      label: variant.label,
      isActive: variant.isActive,
      imageUrl: variant.imageUrl,
      sellingPrice: money(variant.sellingPrice),
      discountPrice: money(variant.discountPrice),
      cost: money(variant.stockItem?.currentCost ?? null),
      stockItemId: variant.stockItem?.id ?? null,
    })),
    stockItems: product.stockItems.map((item) => ({
      id: item.id,
      sku: item.sku,
      cost: money(item.currentCost),
    })),
  };
}

// ---------------------------------------------------------------------------
// Orders (all-store reads)
// ---------------------------------------------------------------------------

const ORDER_STATUSES = [
  'PENDING', 'CONFIRMED', 'PRE_ORDER', 'ON_HOLD', 'READY_TO_DISPATCH', 'PACKAGED',
  'DISPATCHED', 'DELIVERED', 'RETURN_PROCESSING', 'EXCHANGE_PROCESSING', 'RETURNED',
  'EXCHANGED', 'DAMAGED', 'LOST', 'CANCELLED', 'PD_PROCESSING',
] as const;

type OrderListRowLike = Record<string, unknown> & {
  id: string;
  code: string;
  status: string;
  channel: string;
};

function mapOrderListRow(row: OrderListRowLike) {
  const collections = (row.collections as Array<{ amount: unknown }> | undefined) ?? [];
  const collected = collections.reduce((acc, c) => acc + Number(c.amount ?? 0), 0);
  const consignment = row.consignment as { consignmentId?: string; trackingCode?: string; provider?: string } | null | undefined;
  return {
    id: row.id,
    code: row.code,
    status: row.status,
    channel: row.channel,
    storeId: (row.storeId as string | undefined) ?? null,
    customerName: row.customerName ?? null,
    customerPhone: row.customerPhone ?? null,
    customerAltPhone: row.customerAltPhone ?? null,
    orderDate: iso(row.orderDate),
    createdAt: iso(row.createdAt),
    courierStatus: row.courierStatus ?? null,
    settlementStatus: row.settlementStatus ?? null,
    collectableAmount: money((row.collectable as { amount?: unknown } | null | undefined)?.amount),
    collectedAmount: collected.toFixed(2),
    consignmentId: consignment?.consignmentId ?? null,
    trackingCode: consignment?.trackingCode ?? null,
    courierProvider: consignment?.provider ?? null,
    deliveryDistrict: row.deliveryDistrict ?? null,
    deliveryUpazila: row.deliveryUpazila ?? null,
    isExchange: Boolean(row.isExchange),
  };
}

export async function searchOrders(
  ctx: McpActorContext,
  input: {
    query?: string;
    status?: string;
    storeId?: string;
    channel?: string;
    phone?: string;
    customerName?: string;
    from?: string;
    to?: string;
    page?: number;
    pageSize?: number;
  },
) {
  void ctx;
  const { page, pageSize } = pageParams(input);
  const status = input.status && input.status !== 'ALL'
    ? (ORDER_STATUSES as readonly string[]).includes(input.status) ? input.status : null
    : null;
  if (input.status && input.status !== 'ALL' && !status) {
    throw new ValidationError(`Unknown order status "${input.status}".`);
  }
  const result = await listOrders({
    q: input.query?.trim() || undefined,
    status: (status as never) ?? undefined,
    storeId: input.storeId || undefined,
    channel: input.channel || undefined,
    phone: input.phone?.trim() || undefined,
    customerName: input.customerName?.trim() || undefined,
    from: input.from,
    to: input.to,
    page,
    pageSize,
  });
  return {
    orders: result.rows.map((row) => mapOrderListRow(row as unknown as OrderListRowLike)),
    total: result.total,
    page,
    pageSize,
  };
}

export async function getOrder(
  ctx: McpActorContext,
  input: { orderId?: string; code?: string },
) {
  void ctx;
  if (!input.orderId && !input.code) {
    throw new ValidationError('Provide orderId or code.');
  }
  const order = input.orderId ? await getOrderDetail(input.orderId) : await getOrderDetailByCode(input.code!);
  const o = order as unknown as Record<string, unknown>;
  const lines = ((o.lines as Array<Record<string, unknown>>) ?? []).map((line) => ({
    id: line.id,
    sku: line.sku ?? null,
    productTitle: line.productTitle ?? null,
    variantLabel: line.variantLabel ?? null,
    quantity: line.quantity ?? null,
    listPrice: money(line.listPrice),
    unitPrice: money(line.unitPrice),
    productCostSnapshot: money(line.productCostSnapshot),
    discountType: line.discountType ?? null,
    discountValue: money(line.discountValue),
    lineDiscount: money(line.lineDiscount),
    lineTotal: money(line.lineTotal),
    status: line.status ?? null,
    returnedQuantity: line.returnedQuantity ?? null,
    exchangedQuantity: line.exchangedQuantity ?? null,
    productId: (line.stockItem as { productId?: string } | null | undefined)?.productId ?? null,
  }));
  const consignment = (o.consignment ?? null) as Record<string, unknown> | null;
  const deliveries = (o.deliveries as Array<Record<string, unknown>> | undefined) ?? [];
  const firstDelivery = deliveries[0] ?? null;
  return {
    id: o.id,
    code: o.code,
    status: o.status,
    channel: o.channel,
    orderDate: iso(o.orderDate),
    createdAt: iso(o.createdAt),
    confirmedAt: iso(o.confirmedAt),
    dispatchedAt: iso(o.dispatchedAt),
    deliveredAt: iso(o.deliveredAt),
    cancelledAt: iso(o.cancelledAt),
    cancelReason: o.cancelReason ?? null,
    store: o.store ?? null,
    customer: o.customer ?? null,
    customerName: o.customerName ?? null,
    customerPhone: o.customerPhone ?? null,
    customerAltPhone: o.customerAltPhone ?? null,
    deliveryAddress: o.deliveryAddress ?? null,
    deliveryDistrict: o.deliveryDistrict ?? null,
    deliveryUpazila: o.deliveryUpazila ?? null,
    financials: {
      grossAmount: money(o.grossAmount),
      lineDiscountTotal: money(o.lineDiscountTotal),
      orderDiscountAmount: money(o.orderDiscountAmount),
      deliveryCharge: money(o.deliveryCharge),
      collectableAmount: money((o.collectable as { amount?: unknown } | null | undefined)?.amount),
      collections: ((o.collections as Array<Record<string, unknown>>) ?? []).map((c) => ({
        id: c.id, amount: money(c.amount), source: c.source ?? null,
        paymentMethod: c.paymentMethod ?? null, externalRef: c.externalRef ?? null, collectedAt: iso(c.collectedAt),
      })),
      charges: ((o.charges as Array<Record<string, unknown>>) ?? []).map((c) => ({
        id: c.id, amount: money(c.amount), chargeType: c.chargeType ?? null, chargedAt: iso(c.chargedAt),
      })),
    },
    courier: {
      courierStatus: o.courierStatus ?? null,
      settlementStatus: o.settlementStatus ?? null,
      consignmentId: consignment?.consignmentId ?? firstDelivery?.consignmentId ?? null,
      trackingCode: consignment?.trackingCode ?? firstDelivery?.trackingCode ?? null,
      provider: consignment?.provider ?? firstDelivery?.provider ?? null,
      deliveries: deliveries.map((d) => ({
        id: d.id, consignmentId: d.consignmentId ?? null, trackingCode: d.trackingCode ?? null,
        provider: d.provider ?? null, status: d.status ?? null, createdAt: iso(d.createdAt),
      })),
    },
    lines,
    statusHistory: ((o.statusHistory as Array<Record<string, unknown>>) ?? []).map((h) => ({
      fromStatus: h.fromStatus ?? null, toStatus: h.toStatus ?? null, scope: h.scope ?? null,
      quantity: h.quantity ?? null, reason: h.reason ?? null, actorName: h.actorName ?? null, createdAt: iso(h.createdAt),
    })),
    returns: o.returns ?? null,
    refunds: o.refunds ?? null,
    isExchange: Boolean(o.isExchange),
    originalOrderId: o.originalOrderId ?? null,
    labels: o.labels ?? null,
  };
}

// ---------------------------------------------------------------------------
// Customers (all-store reads; no authentication/security fields exist here)
// ---------------------------------------------------------------------------

export async function searchCustomers(
  ctx: McpActorContext,
  input: { query?: string; status?: 'ALL' | 'ACTIVE' | 'INACTIVE' | 'ARCHIVED'; page?: number; pageSize?: number },
) {
  void ctx;
  const { page, pageSize } = pageParams(input);
  const result = await listCustomers({
    q: input.query?.trim() || undefined,
    status: input.status ?? 'ALL',
    page,
    pageSize,
  }) as unknown as { rows?: Array<Record<string, unknown>>; total?: number; customers?: Array<Record<string, unknown>> };
  const rows = result.rows ?? result.customers ?? [];
  return {
    customers: rows.map((row) => ({
      id: row.id,
      code: row.code ?? null,
      name: row.name ?? null,
      primaryPhone: row.primaryPhone ?? null,
      altPhone: row.altPhone ?? null,
      status: row.status ?? null,
      orderCount: row.orderCount ?? null,
      lastOrderAt: iso(row.lastOrderAt),
      totalPurchaseValue: money(row.totalPurchaseValue ?? row.revenue ?? row.totalSpent),
    })),
    total: result.total ?? rows.length,
    page,
    pageSize,
  };
}

export async function getCustomerTool(ctx: McpActorContext, input: { customerId: string }) {
  void ctx;
  const customer = await getCustomer(input.customerId);
  const recent = customer.primaryPhone
    ? await listOrders({ phone: customer.primaryPhone, page: 1, pageSize: 10 }).catch(() => null)
    : null;
  return {
    id: customer.id,
    code: customer.code,
    name: customer.name,
    primaryPhone: customer.primaryPhone,
    altPhone: customer.altPhone,
    status: customer.status,
    email: customer.email,
    notes: customer.notes,
    orderCount: customer.orderCount,
    lastOrderAt: iso(customer.lastOrderAt),
    defaultAddress: customer.defaultAddress,
    addresses: customer.addresses,
    recentOrders: recent ? recent.rows.map((row) => mapOrderListRow(row as unknown as OrderListRowLike)) : [],
    recentOrdersTotal: recent?.total ?? 0,
  };
}

// ---------------------------------------------------------------------------
// Purchases (all-store reads; costs included for the administrator)
// ---------------------------------------------------------------------------

export async function searchPurchases(
  ctx: McpActorContext,
  input: { query?: string; status?: string; storeId?: string; vendorId?: string; page?: number; pageSize?: number },
) {
  void ctx;
  const { page, pageSize } = pageParams(input);
  const result = await listPurchases({
    q: input.query?.trim() || undefined,
    status: (input.status as never) ?? undefined,
    storeId: input.storeId || undefined,
    vendorId: input.vendorId || undefined,
    page,
    pageSize,
  }) as unknown as { rows?: Array<Record<string, unknown>>; total?: number; purchases?: Array<Record<string, unknown>> };
  const rows = result.rows ?? result.purchases ?? [];
  return {
    purchases: rows.map((row) => ({
      id: row.id,
      code: row.code ?? null,
      status: row.status ?? null,
      storeId: row.storeId ?? null,
      vendorName: row.vendorName ?? null,
      purchaseDate: iso(row.purchaseDate),
      totalOrderedQuantity: row.totalOrderedQuantity ?? row.orderedQuantity ?? null,
      totalReceivedQuantity: row.totalReceivedQuantity ?? row.receivedQuantity ?? null,
      declaredTotal: money(row.declaredTotal),
    })),
    total: result.total ?? rows.length,
    page,
    pageSize,
  };
}

export async function getPurchase(ctx: McpActorContext, input: { purchaseId: string }) {
  void ctx;
  // No user argument: the MCP capability layer already authorized this read,
  // and the detail query's staff store check must not scope the agent.
  const purchase = await getPurchaseDetail(input.purchaseId) as unknown as Record<string, unknown>;
  const lines = ((purchase.lines as Array<Record<string, unknown>>) ?? []).map((line) => ({
    id: line.id,
    stockItemId: line.stockItemId ?? null,
    snapshotTitle: line.snapshotTitle ?? null,
    snapshotSku: line.snapshotSku ?? null,
    snapshotVariantLabel: line.snapshotVariantLabel ?? null,
    orderedQuantity: line.orderedQuantity ?? null,
    receivedQuantity: line.receivedQuantity ?? null,
    lostQuantity: line.lostQuantity ?? null,
    extraReceivedQuantity: line.extraReceivedQuantity ?? null,
    outstandingQuantity:
      Number(line.orderedQuantity ?? 0) - Number(line.receivedQuantity ?? 0) - Number(line.lostQuantity ?? 0),
    unitCost: money(line.unitCost),
    lineTotal: money(line.lineTotal),
    productId: (line.stockItem as { productId?: string } | null | undefined)?.productId ?? null,
  }));
  return {
    id: purchase.id,
    code: purchase.code,
    status: purchase.status,
    store: purchase.store ?? null,
    storeId: purchase.storeId ?? null,
    purchaseDate: iso(purchase.purchaseDate),
    vendorName: purchase.vendorName ?? null,
    vendor: purchase.vendor ?? null,
    invoiceNo: purchase.invoiceNo ?? null,
    declaredTotal: money(purchase.declaredTotal),
    extraCharge: money(purchase.extraCharge),
    completedAt: iso(purchase.completedAt),
    lines,
    receipts: ((purchase.receipts as Array<Record<string, unknown>>) ?? []).map((r) => ({
      id: r.id,
      code: r.code ?? null,
      receivedAt: iso(r.receivedAt),
      note: r.note ?? null,
      lines: ((r.lines as Array<Record<string, unknown>>) ?? []).map((l) => ({
        purchaseLineId: l.purchaseLineId ?? null,
        quantity: l.quantity ?? null,
        isExtraReceived: Boolean(l.isExtraReceived),
        unitCost: money(l.unitCost),
        snapshotSku: l.snapshotSku ?? null,
      })),
    })),
  };
}

// ---------------------------------------------------------------------------
// Product proposals (approval-store writes only — never direct mutation)
// ---------------------------------------------------------------------------

async function prepareProposals(
  ctx: McpActorContext,
  actionType: string,
  payloads: Record<string, unknown>[],
) {
  const parsed = createApprovalRequestSchema.parse({
    actionType,
    source: 'AGENT',
    items: payloads,
    correlationId: ctx.correlationId,
  });
  // The approval engine validates EVERY item through its handler before
  // persisting anything: one invalid item rejects the whole batch and
  // leaves no partial request behind.
  const view = await createApprovalRequest(ctx.actor, {
    actionType: parsed.actionType,
    source: 'AGENT',
    items: parsed.items,
    correlationId: ctx.correlationId,
  });
  return {
    reference: view.reference,
    status: view.status,
    expiresAt: view.expiresAt,
    items: view.items.map((item) => ({
      id: item.id,
      targetEntityId: item.targetEntityId,
      title: item.title,
      preview: item.preview,
    })),
    note: 'Nothing has been changed yet. An administrator must review the previews and approve this exact proposal in the BMS approval interface before it executes.',
  };
}

/** Sensible MCP batch bound (the engine itself allows up to 50 items). */
const MAX_BATCH_ITEMS = 25;

function assertBatchSize(items: unknown[], label: string): void {
  if (items.length === 0) {
    throw new ValidationError(`Provide at least one ${label} to propose.`);
  }
  if (items.length > MAX_BATCH_ITEMS) {
    throw new ValidationError(`A single proposal call may contain at most ${MAX_BATCH_ITEMS} ${label}.`);
  }
}

function assertUniqueProductIds(items: Array<{ productId: string }>): void {
  const seen = new Set<string>();
  for (const item of items) {
    if (seen.has(item.productId)) {
      throw new ValidationError(`Duplicate proposal for product ${item.productId} in the same call; combine the changes into one item.`);
    }
    seen.add(item.productId);
  }
}

/** Copy only defined fields (absent stays absent — handlers treat it as "not proposed"). */
function definedFields<T extends Record<string, unknown>>(fields: T): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (value !== undefined) out[key] = value;
  }
  return out;
}

/** Fields of a single-item call with the batch envelope stripped out. */
function singleFields(input: Record<string, unknown>): Record<string, unknown> {
  const fields = { ...input };
  delete fields.items;
  return fields;
}

export type ProductContentProposalFields = {
  title?: string;
  shortDescription?: string | null;
  description?: string | null;
  seoTitle?: string | null;
  seoDescription?: string | null;
  socialTitle?: string | null;
  socialDescription?: string | null;
  socialImage?: string | null;
  specifications?: { label: string; value: string }[];
  tags?: { label: string }[];
  weightGrams?: number | null;
  productLengthMm?: number | null;
  productWidthMm?: number | null;
  productHeightMm?: number | null;
  capacityMl?: number | null;
  strapDropMm?: number | null;
  countryOfOrigin?: string | null;
  warrantyMonths?: number | null;
  warrantyDetails?: string | null;
  sizeGuideOverride?: {
    title?: string | null;
    notes?: string | null;
    chart: { columns: string[]; rows: string[][] };
  } | null;
};

export type ProductContentProposalItem = { productId: string } & ProductContentProposalFields;

export async function prepareProductContentUpdate(
  ctx: McpActorContext,
  input: Partial<ProductContentProposalItem> & { items?: ProductContentProposalItem[] },
) {
  const items: ProductContentProposalItem[] =
    input.items && input.items.length > 0
      ? input.items
      : input.productId
        ? [{ productId: input.productId, ...definedFields(singleFields(input)) }]
        : [];
  assertBatchSize(items, 'product items');
  assertUniqueProductIds(items);
  const payloads = items.map((item) => {
    const { productId, ...fields } = item;
    return { productId, ...definedFields(fields) };
  });
  return prepareProposals(ctx, 'product.update_content', payloads);
}

export type ProductMediaProposalItem = {
  productId: string;
  primaryImage?: string | null;
  images?: {
    url: string;
    alt?: string | null;
    source?: {
      url?: string;
      filename?: string;
      provider?: string;
      pageUrl?: string;
      attribution?: string;
      license?: string;
    };
  }[];
};

export async function prepareProductMediaUpdate(
  ctx: McpActorContext,
  input: Partial<ProductMediaProposalItem> & { items?: ProductMediaProposalItem[] },
) {
  const items: ProductMediaProposalItem[] =
    input.items && input.items.length > 0
      ? input.items
      : input.productId
        ? [{ productId: input.productId, ...definedFields(singleFields(input)) }]
        : [];
  assertBatchSize(items, 'product items');
  assertUniqueProductIds(items);
  const payloads = items.map((item) => {
    const { productId, ...fields } = item;
    return { productId, ...definedFields(fields as Record<string, unknown>) };
  });
  return prepareProposals(ctx, 'product.update_media', payloads);
}

export type ProductClassificationProposalItem = {
  productId: string;
  brandId?: string | null;
  isFeatured?: boolean;
};

export async function prepareProductClassificationUpdate(
  ctx: McpActorContext,
  input: Partial<ProductClassificationProposalItem> & { items?: ProductClassificationProposalItem[] },
) {
  const items: ProductClassificationProposalItem[] =
    input.items && input.items.length > 0
      ? input.items
      : input.productId
        ? [{ productId: input.productId, ...definedFields(singleFields(input)) }]
        : [];
  assertBatchSize(items, 'product items');
  assertUniqueProductIds(items);
  const payloads = items.map((item) => {
    const { productId, ...fields } = item;
    return { productId, ...definedFields(fields) };
  });
  return prepareProposals(ctx, 'product.update_classification', payloads);
}

export type ProductStatusProposalItem = {
  productId: string;
  /** Target editable status: ACTIVE (activate) or INACTIVE (deactivate). */
  status: 'ACTIVE' | 'INACTIVE';
};

/**
 * Status proposals split into the two registered lifecycle actions
 * (product.activate / product.deactivate), so one call may create up to
 * two approval requests. Every product is read and validated BEFORE any
 * request is created — a bad item aborts the whole call.
 */
export async function prepareProductStatusUpdate(
  ctx: McpActorContext,
  input: Partial<ProductStatusProposalItem> & { items?: ProductStatusProposalItem[] },
) {
  const items: ProductStatusProposalItem[] =
    input.items && input.items.length > 0
      ? input.items
      : input.productId && input.status
        ? [{ productId: input.productId, status: input.status }]
        : [];
  assertBatchSize(items, 'product items');
  assertUniqueProductIds(items);

  const groups = new Map<'product.activate' | 'product.deactivate', Array<{ productId: string }>>();
  for (const item of items) {
    const product = await getProductDetail(item.productId, ctx.actor);
    if (product.status === 'ARCHIVED') {
      throw new ValidationError(`Product "${product.title}" is archived and cannot be status-proposed.`);
    }
    if (product.status === item.status) {
      throw new ValidationError(`Product "${product.title}" is already ${item.status}; nothing to propose.`);
    }
    const actionType = item.status === 'ACTIVE' ? 'product.activate' : 'product.deactivate';
    const list = groups.get(actionType) ?? [];
    list.push({ productId: item.productId });
    groups.set(actionType, list);
  }

  const requests = [];
  for (const [actionType, payloads] of groups) {
    requests.push({ actionType, ...(await prepareProposals(ctx, actionType, payloads)) });
  }
  return {
    requests,
    note: 'Nothing has been changed yet. Each request must be reviewed and approved in the BMS approval interface before it executes.',
  };
}

export type ProductStockPolicyProposalItem = {
  productId: string;
  lowStockThreshold?: number | null;
  variantThresholds?: { variantId: string; lowStockThreshold: number | null }[];
};

export async function prepareProductStockPolicyUpdate(
  ctx: McpActorContext,
  input: Partial<ProductStockPolicyProposalItem> & { items?: ProductStockPolicyProposalItem[] },
) {
  const items: ProductStockPolicyProposalItem[] =
    input.items && input.items.length > 0
      ? input.items
      : input.productId
        ? [{ productId: input.productId, ...definedFields(singleFields(input)) }]
        : [];
  assertBatchSize(items, 'product items');
  assertUniqueProductIds(items);
  const payloads = items.map((item) => {
    const { productId, ...fields } = item;
    return { productId, ...definedFields(fields) };
  });
  return prepareProposals(ctx, 'product.update_stock_policy', payloads);
}

export type ProductVariantMediaProposalItem = {
  productId: string;
  variantId: string;
  imageUrl?: string | null;
  isActive?: boolean;
  source?: {
    url?: string;
    filename?: string;
    provider?: string;
    pageUrl?: string;
    attribution?: string;
    license?: string;
  };
};

export async function prepareProductVariantMediaUpdate(
  ctx: McpActorContext,
  input: Partial<ProductVariantMediaProposalItem> & { items?: ProductVariantMediaProposalItem[] },
) {
  const items: ProductVariantMediaProposalItem[] =
    input.items && input.items.length > 0
      ? input.items
      : input.productId && input.variantId
        ? [{ productId: input.productId, variantId: input.variantId, ...definedFields(singleFields(input)) }]
        : [];
  assertBatchSize(items, 'variant items');
  const seen = new Set<string>();
  for (const item of items) {
    const key = `${item.productId}:${item.variantId}`;
    if (seen.has(key)) {
      throw new ValidationError(`Duplicate proposal for variant ${item.variantId} in the same call; combine the changes into one item.`);
    }
    seen.add(key);
  }
  const payloads = items.map((item) => {
    const { productId, ...fields } = item;
    return { productId, ...definedFields(fields as Record<string, unknown>) };
  });
  return prepareProposals(ctx, 'product.update_variant_media', payloads);
}

// ---------------------------------------------------------------------------
// Media library (narrow direct operations) + image discovery
// ---------------------------------------------------------------------------

export async function searchProductImages(
  ctx: McpActorContext,
  input: { query: string; limit?: number; externalLimit?: number },
) {
  const limit = Math.min(Math.max(1, input.limit ?? 20), 50);
  const externalLimit = Math.min(Math.max(0, input.externalLimit ?? 10), 50);
  const context = await getMediaContext();
  const [library, external] = await Promise.all([
    searchMedia(context, input.query, 'images').catch(() => null),
    externalLimit > 0
      ? searchExternalProductImages(input.query, externalLimit)
      : Promise.resolve([]),
  ]);
  return {
    note: 'libraryImages are existing BMS media assets. externalCandidates come from a licence-aware external provider: licence labels are provider-reported and UNVERIFIED — never treat inclusion as commercial-use permission. Importing an external candidate uses the protected media upload pipeline; the source metadata should be carried into the media proposal.',
    libraryImages: (library?.assets ?? []).slice(0, limit).map((asset) => ({
      id: asset.id,
      filename: asset.filename,
      url: asset.url,
      altText: asset.altText,
      mimeType: asset.mimeType,
      sizeBytes: asset.sizeBytes,
    })),
    externalCandidates: external.map((c) => ({
      url: c.url,
      sourcePageUrl: c.sourcePageUrl,
      provider: c.provider,
      title: c.title,
      creator: c.creator,
      attribution: c.attribution,
      license: c.license,
      licenseLabel: c.licenseLabel,
      licenseVerified: c.licenseVerified,
      width: c.width,
      height: c.height,
    })),
  };
}

export async function createMediaFolderTool(
  ctx: McpActorContext,
  input: { name: string; parentId?: string | null },
) {
  const context = await getMediaContext();
  const folder = await createMediaFolder(ctx.actor, context, {
    name: input.name,
    parentId: input.parentId ?? null,
  });
  return {
    id: folder.id,
    name: folder.name,
    path: folder.path,
    parentId: folder.parentId,
  };
}

const MAX_UPLOAD_BASE64_CHARS = 40_000_000; // ~30 MB decoded; settings enforce the real limit.

export async function uploadMediaTool(
  ctx: McpActorContext,
  input: { filename: string; contentBase64: string; mimeType?: string; folderId?: string | null; altText?: string | null },
) {
  if (!input.contentBase64 || input.contentBase64.length > MAX_UPLOAD_BASE64_CHARS) {
    throw new ValidationError('Uploaded content is empty or too large.');
  }
  const body = Buffer.from(input.contentBase64, 'base64');
  if (body.byteLength === 0) throw new ValidationError('Uploaded content could not be decoded.');
  const context = await getMediaContext();
  const asset = await uploadAssetBuffer(ctx.actor, context, {
    folderId: input.folderId ?? null,
    filename: input.filename,
    declaredMimeType: input.mimeType ?? 'application/octet-stream',
    body,
    altText: input.altText ?? null,
  });
  const dto = toAssetDto(asset, 0, context);
  return {
    id: dto.id,
    filename: dto.filename,
    url: dto.url,
    mimeType: dto.mimeType,
    sizeBytes: dto.sizeBytes,
    folderId: dto.folderId,
  };
}

export async function uploadMediaFromUrlTool(
  ctx: McpActorContext,
  input: { url: string; folderId?: string | null; filename?: string },
) {
  // Existing SSRF-safe importer: DNS/IP validation, redirect re-validation,
  // size limits, timeouts, and content-signature checks all stay intact.
  const context = await getMediaContext();
  const asset = await importAssetFromUrl(ctx.actor, context, {
    url: input.url,
    folderId: input.folderId ?? null,
    ...(input.filename ? { filename: input.filename } : {}),
  });
  const dto = toAssetDto(asset, 0, context);
  return {
    id: dto.id,
    filename: dto.filename,
    url: dto.url,
    mimeType: dto.mimeType,
    sizeBytes: dto.sizeBytes,
    folderId: dto.folderId,
    sourceUrl: input.url,
  };
}

export async function moveMediaTool(
  ctx: McpActorContext,
  input: { assetIds: string[]; folderId?: string | null },
) {
  if (input.assetIds.length === 0 || input.assetIds.length > 50) {
    throw new ValidationError('Move between 1 and 50 assets at a time.');
  }
  const context = await getMediaContext();
  const moved = await moveMediaAssets(ctx.actor, context, {
    assetIds: input.assetIds,
    folderId: input.folderId ?? null,
  });
  return {
    moved: moved.map((asset) => {
      const dto = toAssetDto(asset, 0, context);
      return { id: dto.id, filename: dto.filename, url: dto.url, folderId: dto.folderId };
    }),
  };
}

// ---------------------------------------------------------------------------
// Approvals (read-only from MCP; decisions happen in the BMS interface)
// ---------------------------------------------------------------------------

export async function getPendingApproval(ctx: McpActorContext, input: { reference: string }) {
  const view = await getApprovalRequest(ctx.actor, input.reference);
  return {
    reference: view.reference,
    feature: view.feature,
    actionType: view.actionType,
    source: view.source,
    status: view.status,
    requestedBy: view.requestedByLabel,
    expiresAt: view.expiresAt,
    itemCounts: view.itemCounts,
    availableActions: view.availableActions,
    items: view.items.map((item) => ({
      id: item.id,
      title: item.title,
      targetEntityId: item.targetEntityId,
      status: item.status,
      preview: item.preview,
      failureCode: item.failureCode,
      failureReason: item.failureReason,
    })),
    note: 'Decisions are made by an administrator in the BMS approval interface (/approvals). The MCP service key cannot approve or execute proposals.',
  };
}

// ---------------------------------------------------------------------------
// Sales / regional demand / marketing (read-only, all stores)
// ---------------------------------------------------------------------------

const METHODOLOGY =
  'Sales semantics follow the BMS sales report: cancelled orders excluded; orderedUnits = summed quantities on non-cancelled orders; realisedUnits/netSales count only DELIVERED/EXCHANGED lines (goods the customer kept).';

export async function getSalesSummary(
  ctx: McpActorContext,
  input: RangeInput & { storeId?: string; channel?: string; categoryId?: string },
) {
  void ctx;
  const range = dateRange(input);
  const byChannel = await salesByChannel(allStoreFilters(input), range);
  return {
    range,
    methodology: METHODOLOGY,
    headline: byChannel.headline,
    byChannel: byChannel.table.rows,
    totals: byChannel.table.totals,
  };
}

type SalesRow = Record<string, unknown>;

function sumRows(rows: SalesRow[], key: string): number {
  return rows.reduce((acc, row) => acc + Number(row[key] ?? 0), 0);
}

export async function getProductSales(
  ctx: McpActorContext,
  input: RangeInput & { productId?: string; variant?: boolean; storeId?: string; channel?: string; limit?: number },
) {
  const range = dateRange(input);
  const filters = allStoreFilters(input);
  const variant = Boolean(input.productId) || Boolean(input.variant);

  let skus: Set<string> | null = null;
  if (input.productId) {
    const product = await getProductDetail(input.productId, ctx.actor);
    skus = new Set([product.baseSku, ...product.variants.map((v) => v.sku)]);
  }

  const current = await salesByProduct(filters, range, variant);
  let rows = current.table.rows as SalesRow[];
  if (skus) rows = rows.filter((row) => skus!.has(String(row.sku)));

  const days = Math.round((Date.parse(range.to) - Date.parse(range.from)) / 86_400_000) + 1;
  const prevEnd = new Date(`${range.from}T00:00:00Z`);
  prevEnd.setUTCDate(prevEnd.getUTCDate() - 1);
  const prevStart = new Date(prevEnd);
  prevStart.setUTCDate(prevStart.getUTCDate() - (days - 1));
  const previous = await salesByProduct(
    filters,
    { from: prevStart.toISOString().slice(0, 10), to: prevEnd.toISOString().slice(0, 10) },
    variant,
  );
  let prevRows = previous.table.rows as SalesRow[];
  if (skus) prevRows = prevRows.filter((row) => skus!.has(String(row.sku)));

  return {
    range,
    methodology: METHODOLOGY,
    rows: rows.slice(0, Math.min(Math.max(1, input.limit ?? 50), 200)).map((row) => ({
      product: row.product,
      sku: row.sku,
      variant: row.variant ?? null,
      orderedUnits: Number(row.units ?? 0),
      realisedUnits: Number(row.realisedUnits ?? 0),
      discounts: row.discounts ?? '0',
      realisedNetSales: String(row.netSales ?? '0'),
    })),
    comparison: {
      currentOrderedUnits: sumRows(rows, 'units'),
      currentRealisedUnits: sumRows(rows, 'realisedUnits'),
      currentRealisedNetSales: sumRows(rows, 'netSales').toFixed(2),
      previousOrderedUnits: sumRows(prevRows, 'units'),
      previousRealisedUnits: sumRows(prevRows, 'realisedUnits'),
      previousRealisedNetSales: sumRows(prevRows, 'netSales').toFixed(2),
    },
  };
}

export async function getRegionalDemand(
  ctx: McpActorContext,
  input: RangeInput & { productId?: string; groupBy?: 'district' | 'upazila'; storeId?: string; channel?: string },
) {
  void ctx;
  const range = dateRange(input);
  const rows = await getRegionalProductDemand(allStoreFilters(input), range, {
    productId: input.productId ?? null,
    groupBy: input.groupBy ?? 'district',
  });
  return {
    range,
    methodology: `${METHODOLOGY} Regions come from the delivery district/upazila snapshot on each order; no customer names, phones, or addresses are exposed. Product filter applies to the order lines' stock items.`,
    rows,
  };
}

const MIN_REALISED_UNITS_FOR_CONFIDENCE = 25;

export async function getMarketingRecommendations(
  ctx: McpActorContext,
  input: RangeInput & { limit?: number },
) {
  const range = dateRange(input);
  const filters = allStoreFilters({});
  const limit = Math.min(Math.max(1, input.limit ?? 5), 10);

  const [byVariant, regional] = await Promise.all([
    salesByProduct(filters, range, true),
    getRegionalProductDemand(filters, range, { groupBy: 'district' }),
  ]);
  const allRows = byVariant.table.rows as SalesRow[];
  const totalRealisedUnits = sumRows(allRows, 'realisedUnits');
  const totalRealisedNet = sumRows(allRows, 'netSales');
  const sufficientSample = totalRealisedUnits >= MIN_REALISED_UNITS_FOR_CONFIDENCE;

  const topRows = allRows
    .filter((row) => Number(row.netSales ?? 0) > 0)
    .slice(0, limit);

  const recommendations = [];
  for (const row of topRows) {
    const sku = String(row.sku);
    let readiness: { hasPrimaryImage: boolean; hasDescription: boolean; availableUnits: number | null } = {
      hasPrimaryImage: false,
      hasDescription: false,
      availableUnits: null,
    };
    let resolutionNote: string | null = null;
    try {
      const resolved = await resolveExactProductSku(sku);
      const allStoreActor = await createAllStoreAgentActor();
      const [detail, inventory] = await Promise.all([
        getProductDetail(resolved.productId, ctx.actor).catch(() => null),
        getProductInventoryView(allStoreActor, resolved.productId).catch(() => null),
      ]);
      readiness = {
        hasPrimaryImage: Boolean(detail?.primaryImage),
        hasDescription: Boolean(detail?.description?.trim()),
        availableUnits: inventory?.hasInventoryScope ? inventory.figures.available.visible : null,
      };
    } catch (error) {
      resolutionNote = error instanceof Error ? error.message : 'Exact SKU resolution failed; readiness unknown.';
    }
    const orderedUnits = Number(row.units ?? 0);
    const realisedUnits = Number(row.realisedUnits ?? 0);
    recommendations.push({
      product: row.product,
      sku,
      variant: row.variant ?? null,
      orderedUnits,
      realisedUnits,
      realisedNetSales: String(row.netSales ?? '0'),
      confidence: !sufficientSample ? 'low — insufficient realised sample in range' : realisedUnits >= 10 ? 'high' : 'medium',
      readiness,
      reasons: [
        `Realised seller in ${range.from}..${range.to}: ${realisedUnits} realised units / ${orderedUnits} ordered`,
        ...(resolutionNote ? [resolutionNote] : []),
        readiness.hasPrimaryImage ? 'Has a primary image' : 'Missing a primary image — fix before promoting',
        readiness.hasDescription ? 'Has product copy' : 'Missing description — prepare content before promoting',
        readiness.availableUnits === null
          ? 'Stock check unavailable'
          : readiness.availableUnits > 0
            ? `${readiness.availableUnits} units available across all stores`
            : 'No available stock in any store — do not promote yet',
      ],
      suggestedAngle: readiness.hasPrimaryImage && readiness.hasDescription && (readiness.availableUnits ?? 0) > 0
        ? 'Sales campaign using the existing primary image and product copy'
        : 'Prepare content/media and confirm stock first, then promote',
    });
  }

  return {
    range,
    methodology: METHODOLOGY,
    dataQuality: {
      totalRealisedUnits,
      totalRealisedNetSales: totalRealisedNet.toFixed(2),
      sufficientSample,
      note: sufficientSample
        ? 'Realised sample meets the confidence threshold.'
        : `Only ${totalRealisedUnits} realised units in range (threshold ${MIN_REALISED_UNITS_FOR_CONFIDENCE}) — treat rankings as indicative, not conclusive.`,
    },
    topRegions: regional.slice(0, 3),
    recommendations,
    limitations: [
      'No advertising platform data is integrated: no ROAS, conversion, or campaign performance claims are made.',
      'Recommendations are advisory only; nothing is published and no budget is spent.',
      'Ordered units include undelivered orders; only realised units/net sales reflect kept goods.',
    ],
  };
}

// ---------------------------------------------------------------------------
// Purchase recommendations (read-only, transparent formula, measured lead time)
// ---------------------------------------------------------------------------

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
}

export async function getPurchaseRecommendations(
  ctx: McpActorContext,
  input: {
    productId?: string;
    windowDays?: number;
    leadTimeDays?: number;
    safetyDays?: number;
    limit?: number;
  },
) {
  const windowDays = Math.min(Math.max(1, input.windowDays ?? 30), 180);
  const safetyDays = Math.min(Math.max(0, input.safetyDays ?? 7), 90);
  const today = businessDateKey(new Date());
  const start = new Date(`${today}T00:00:00Z`);
  start.setUTCDate(start.getUTCDate() - (windowDays - 1));
  const range = dateRange({ from: start.toISOString().slice(0, 10), to: today });

  const byVariant = await salesByProduct(allStoreFilters({}), range, true);
  const allRows = byVariant.table.rows as SalesRow[];

  const candidates: { productId: string; sku: string; label: string }[] = [];
  const unresolvedSkus: string[] = [];
  if (input.productId) {
    const product = await getProductDetail(input.productId, ctx.actor);
    candidates.push({ productId: product.id, sku: product.baseSku, label: product.title });
  } else {
    const limit = Math.min(Math.max(1, input.limit ?? 10), 25);
    for (const row of allRows) {
      if (candidates.length >= limit) break;
      if (Number(row.units ?? 0) <= 0) continue;
      try {
        const resolved = await resolveExactProductSku(String(row.sku));
        if (!candidates.some((c) => c.productId === resolved.productId)) {
          candidates.push({ productId: resolved.productId, sku: String(row.sku), label: String(row.product) });
        }
      } catch {
        unresolvedSkus.push(String(row.sku));
      }
    }
  }

  const allStoreActor = await createAllStoreAgentActor();
  const recommendations = [];
  for (const candidate of candidates) {
    const [detail, inventory, history] = await Promise.all([
      getProductDetail(candidate.productId, ctx.actor),
      getProductInventoryView(allStoreActor, candidate.productId).catch(() => null),
      getProductPurchaseHistory(candidate.productId),
    ]);
    const productSkus = new Set([detail.baseSku, ...detail.variants.map((v) => v.sku)]);
    const productRows = allRows.filter((row) => productSkus.has(String(row.sku)));
    const orderedUnits = productRows.reduce((acc, row) => acc + Number(row.units ?? 0), 0);
    const realisedUnits = productRows.reduce((acc, row) => acc + Number(row.realisedUnits ?? 0), 0);
    // Demand pace uses realised (kept-goods) units; ordered-only would
    // overstate replenishment need. Fall back to ordered when nothing has
    // realised yet, and say so.
    const demandBasis = realisedUnits > 0 ? 'realised' : 'ordered (no realised units in window)';
    const demandUnits = realisedUnits > 0 ? realisedUnits : orderedUnits;
    const dailyDemand = demandUnits / windowDays;

    // Lead time: caller override, else the MEDIAN ACTUAL purchase-to-first-
    // receipt time from receipt history. Never estimated from purchase-date
    // gaps. Falls back to a labelled default with low confidence.
    const leadSamples = history.flatMap((h) => h.receiptLeadDays);
    const measuredLead = median(leadSamples);
    const leadTimeDays = input.leadTimeDays ?? (measuredLead !== null ? Math.min(Math.max(Math.round(measuredLead), 1), 120) : 14);
    const leadSource = input.leadTimeDays
      ? 'caller-provided'
      : measuredLead !== null
        ? `median actual purchase-to-receipt time (${leadSamples.length} receipts)`
        : 'default assumption — no receipt history exists yet';

    const available = inventory?.hasInventoryScope ? inventory.figures.available.visible : 0;
    const incomingTransit = inventory?.hasInventoryScope ? inventory.figures.incomingTransit.visible : 0;
    const outstanding = history.reduce((acc, h) => acc + h.outstandingQuantity, 0);
    // Projected position WITHOUT double-counting: outstanding purchase
    // quantities are exactly what the IN_AIR bucket holds, so inAir is
    // deliberately excluded here; incomingTransit is transfer/returns
    // pipeline stock and is additive.
    const projected = available + incomingTransit + outstanding;
    const forecastDemand = dailyDemand * leadTimeDays;
    const safetyStock = dailyDemand * safetyDays;
    const recommendedQuantity = Math.max(0, Math.ceil(forecastDemand + safetyStock - projected));
    const coverageDays = dailyDemand > 0 ? Math.round(projected / dailyDemand) : null;
    const confidence =
      measuredLead !== null && leadSamples.length >= 3 && realisedUnits >= 50
        ? 'high'
        : measuredLead !== null || realisedUnits >= 20
          ? 'medium'
          : 'low';

    recommendations.push({
      productId: candidate.productId,
      product: candidate.label,
      baseSku: detail.baseSku,
      orderedUnits,
      realisedUnits,
      demandBasis,
      dailyDemand: Number(dailyDemand.toFixed(2)),
      availableUnits: inventory?.hasInventoryScope ? available : null,
      incomingTransitUnits: inventory?.hasInventoryScope ? incomingTransit : null,
      outstandingPurchaseUnits: outstanding,
      projectedStockPosition: projected,
      estimatedCoverageDays: coverageDays,
      leadTimeDays,
      leadTimeSource: leadSource,
      leadTimeSamples: leadSamples.length,
      safetyDays,
      suggestedQuantity: recommendedQuantity,
      confidence,
      vendors: [...new Set(history.flatMap((h) => h.vendors))],
      formula: 'max(0, forecast demand during lead time + safety stock − projected stock position)',
      projectedPositionNote:
        'Projected = available + incoming transit + outstanding purchase quantities. The IN_AIR bucket is the same outstanding purchase stock seen from the movement side, so it is not added twice.',
      reason:
        recommendedQuantity > 0
          ? `Demand of ~${dailyDemand.toFixed(1)}/day (${demandBasis}) covers stock in ${coverageDays ?? '?'} days; ordering ${recommendedQuantity} keeps supply through lead time plus safety stock.`
          : 'Projected stock (on hand + in transit + outstanding purchases) covers forecast demand plus safety stock.',
    });
  }

  return {
    range,
    windowDays,
    safetyDays,
    unresolvedSkus,
    methodology:
      'Recommendation-only. Lead time is measured from actual purchase-to-first-receipt history when available (never estimated from purchase-date gaps) and otherwise falls back to a labelled 14-day assumption. Create purchase orders in BMS manually.',
    recommendations,
  };
}

// ---------------------------------------------------------------------------
// Inventory (all stores)
// ---------------------------------------------------------------------------

function visibleBuckets(figures: {
  available: { visible: number }; booked: { visible: number }; incomingTransit: { visible: number };
  outgoingTransit: { visible: number }; damaged: { visible: number }; complete: { visible: number };
  lost: { visible: number }; inAir: { visible: number }; lostInAir: { visible: number };
}) {
  return {
    available: figures.available.visible,
    booked: figures.booked.visible,
    incomingTransit: figures.incomingTransit.visible,
    outgoingTransit: figures.outgoingTransit.visible,
    damaged: figures.damaged.visible,
    complete: figures.complete.visible,
    lost: figures.lost.visible,
    inAir: figures.inAir.visible,
    lostInAir: figures.lostInAir.visible,
  };
}

export async function getStock(ctx: McpActorContext, input: { productId: string }) {
  void ctx;
  const actor = await createAllStoreAgentActor();
  const view = await getProductInventoryView(actor, input.productId);
  if (!view) throw new NotFoundError('Product');
  return {
    productId: view.productId,
    title: view.title,
    baseSku: view.baseSku,
    stores: view.storeNames,
    totals: visibleBuckets(view.figures),
    items: view.items.map((item) => ({
      stockItemId: item.stockItemId,
      sku: item.sku,
      label: item.label,
      buckets: visibleBuckets(item.figures),
      byStore: item.byStore,
    })),
    note: 'Business-wide figures across all active stores (agent all-store read).',
  };
}

export async function getInventoryMovements(
  ctx: McpActorContext,
  input: {
    storeId?: string;
    stockItemId?: string;
    bucket?: string;
    movementType?: string;
    referenceType?: string;
    referenceId?: string;
    query?: string;
    page?: number;
    pageSize?: number;
  },
) {
  void ctx;
  const { page, pageSize } = pageParams(input, 25, 100);
  const result = await listMovements({
    storeId: input.storeId || undefined,
    stockItemId: input.stockItemId || undefined,
    bucket: input.bucket || undefined,
    movementType: input.movementType || undefined,
    referenceType: input.referenceType || undefined,
    referenceId: input.referenceId || undefined,
    q: input.query?.trim() || undefined,
    page,
    pageSize,
  });
  return {
    movements: result.rows.map((row) => ({
      id: row.id,
      createdAt: iso(row.createdAt),
      sku: row.stockItem?.sku ?? null,
      title: row.stockItem?.title ?? null,
      variantLabel: row.stockItem?.variantLabel ?? null,
      stockItemId: row.stockItem?.id ?? null,
      quantity: row.quantity,
      sourceBucket: row.sourceBucket,
      destinationBucket: row.destinationBucket,
      movementType: row.movementType,
      referenceType: row.referenceType,
      referenceNumber: row.referenceNumber ?? null,
      reason: row.reason ?? null,
      sourceStore: row.sourceStore ? { id: row.sourceStore.id, name: row.sourceStore.name } : null,
      destinationStore: row.destinationStore ? { id: row.destinationStore.id, name: row.destinationStore.name } : null,
      actorName: row.actorName ?? null,
    })),
    total: result.total,
    page,
    pageSize,
  };
}

export async function getRackLocation(
  ctx: McpActorContext,
  input: { storeId: string; productId?: string; variantId?: string; stockItemId?: string },
) {
  let stockItemId = input.stockItemId;
  if (!stockItemId) {
    if (!input.productId) throw new ValidationError('Provide stockItemId, or productId with variantId.');
    const product = await getProductDetail(input.productId, ctx.actor);
    const variant = input.variantId
      ? product.variants.find((v) => v.id === input.variantId)
      : product.variants.length === 1
        ? product.variants[0]
        : undefined;
    if (!variant?.stockItem) {
      throw new ValidationError('Could not resolve a single stock item for this product; provide variantId or stockItemId.');
    }
    stockItemId = variant.stockItem.id;
  }
  const actor = await createAllStoreAgentActor();
  const details = await getVariantRackDetails(actor, input.storeId, stockItemId);
  return {
    storeId: input.storeId,
    stockItem: details.stockItem,
    racks: details.racks,
  };
}
