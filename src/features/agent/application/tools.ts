import { getProductDetail, listProductGrid } from '@/features/catalogue/server';
import {
  applyApprovalRequest,
  applyApprovedItem,
  approveApprovalItem,
  approveApprovalRequest,
  createApprovalRequest,
  createApprovalRequestSchema,
  getApprovalRequest,
  rejectApprovalItem,
  rejectApprovalRequest,
} from '@/features/approvals/server';
import { getVariantRackDetails } from '@/features/inventory/server';
import { getMediaContext, searchMedia } from '@/features/media/server';
import { getProductPurchaseHistory } from '@/features/purchases/server';
import {
  getRegionalProductDemand,
  salesByChannel,
  salesByProduct,
  scopeReportFilters,
  type ReportFilters,
  type ReportRange,
} from '@/features/reports/server';
import { getProductInventoryView } from '@/features/stock/server';
import { canAny, getStoresWithPermission, requireGlobalPermission } from '@/lib/auth/authorize';
import type { PermissionKey } from '@/lib/permissions/catalogue';
import { businessDateKey } from '@/lib/dates';
import { ForbiddenError, NotFoundError, ValidationError } from '@/lib/errors';
import { McpToolError } from './errors';
import type { McpActorContext } from './auth';

/**
 * MCP tool services. Every function calls existing BMS application services
 * (through feature server barrels) — no business rule is reimplemented and
 * no business table is mutated here. Read tools additionally strip fields
 * the agent must never see (costs, prices on stock rows, customer PII).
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

function scopedFilters(ctx: McpActorContext, input: { storeId?: string | null; channel?: string | null; categoryId?: string | null }): ReportFilters {
  return scopeReportFilters(ctx.actor, {
    storeIds: input.storeId ? [input.storeId] : undefined,
    channel: input.channel ?? undefined,
    categoryId: input.categoryId ?? undefined,
  });
}

function requireAnyStorePermission(ctx: McpActorContext, key: PermissionKey): void {
  if (!ctx.actor.isSuperAdmin && getStoresWithPermission(ctx.actor, key).length === 0) {
    throw new ForbiddenError(`This actor cannot read this data (requires ${key} in at least one store).`);
  }
}

function requireHuman(ctx: McpActorContext): void {
  if (ctx.actorKind !== 'HUMAN') {
    throw new McpToolError(
      'APPROVAL_REQUIRED',
      'This tool requires a verified human identity assertion from the Hermes gateway. The agent service identity can propose and read, but never approve or execute its own proposals.',
      403,
    );
  }
}

/** Resolve an exact variant/base SKU to a product id via catalogue search. */
async function resolveProductIdBySku(sku: string): Promise<string | null> {
  const grid = await listProductGrid({ q: sku, status: 'ACTIVE', page: 1, pageSize: 10 });
  const exact = grid.rows.find((row) => row.baseSku.toLowerCase() === sku.toLowerCase());
  return (exact ?? grid.rows[0])?.id ?? null;
}

// ---------------------------------------------------------------------------
// Products
// ---------------------------------------------------------------------------

export async function searchProducts(
  ctx: McpActorContext,
  input: { query?: string; categoryId?: string; status?: 'ACTIVE' | 'INACTIVE' | 'ARCHIVED'; page?: number; pageSize?: number },
) {
  if (!canAny(ctx.actor, 'products.view', 'products.lookup')) {
    throw new ForbiddenError('This actor cannot search products (requires products.view or products.lookup).');
  }
  const pageSize = Math.min(Math.max(1, input.pageSize ?? 20), 50);
  const grid = await listProductGrid({
    q: input.query?.trim() || undefined,
    status: input.status ?? 'ACTIVE',
    categoryId: input.categoryId || undefined,
    page: Math.max(1, input.page ?? 1),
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
    })),
    total: grid.total,
    counts: grid.counts,
  };
}

export async function getProduct(ctx: McpActorContext, input: { productId: string }) {
  requireGlobalPermission(ctx.actor, 'products.view');
  const product = await getProductDetail(input.productId, ctx.actor);
  // Deliberately excludes prices and every cost field — the agent never
  // sees commercial terms it does not need.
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
      stockItemId: variant.stockItem?.id ?? null,
    })),
  };
}

// ---------------------------------------------------------------------------
// Proposals + approvals
// ---------------------------------------------------------------------------

async function prepareProposal(
  ctx: McpActorContext,
  actionType: 'product.update_content' | 'product.update_media',
  payload: Record<string, unknown>,
) {
  const parsed = createApprovalRequestSchema.parse({
    actionType,
    source: 'AGENT',
    items: [payload],
    correlationId: ctx.correlationId,
  });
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
    note: 'Nothing has been changed yet. An authorized approver must approve this exact proposal before it executes.',
  };
}

export async function prepareProductContentUpdate(
  ctx: McpActorContext,
  input: {
    productId: string;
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
  },
) {
  const { productId, ...fields } = input;
  return prepareProposal(ctx, 'product.update_content', { productId, ...fields });
}

export async function prepareProductMediaUpdate(
  ctx: McpActorContext,
  input: {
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
  },
) {
  return prepareProposal(ctx, 'product.update_media', { ...input });
}

export async function searchProductImages(
  ctx: McpActorContext,
  input: { query: string; limit?: number },
) {
  requireGlobalPermission(ctx.actor, 'products.media.manage');
  const limit = Math.min(Math.max(1, input.limit ?? 20), 50);
  const context = await getMediaContext();
  const result = await searchMedia(context, input.query, 'images');
  return {
    note: 'Candidates are existing BMS media-library assets only. No external image search is performed, and inclusion here says nothing about commercial usage rights.',
    images: result.assets.slice(0, limit).map((asset) => ({
      id: asset.id,
      filename: asset.filename,
      url: asset.url,
      altText: asset.altText,
      mimeType: asset.mimeType,
      sizeBytes: asset.sizeBytes,
    })),
  };
}

export async function getPendingApproval(ctx: McpActorContext, input: { reference: string }) {
  const view = await getApprovalRequest(ctx.actor, input.reference);
  return {
    reference: view.reference,
    reference_note: 'Approvals are referenced by this exact code in Telegram — never a generic yes.',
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
  };
}

export async function approvePendingChange(
  ctx: McpActorContext,
  input: { reference: string; itemId?: string },
) {
  requireHuman(ctx);
  if (input.itemId) {
    await approveApprovalItem(ctx.actor, { reference: input.reference, itemId: input.itemId, correlationId: ctx.correlationId });
    const outcome = await applyApprovedItem(ctx.actor, {
      reference: input.reference,
      itemId: input.itemId,
      correlationId: ctx.correlationId,
    });
    return { reference: input.reference, outcomes: [outcome] };
  }
  await approveApprovalRequest(ctx.actor, { reference: input.reference, correlationId: ctx.correlationId });
  const applied = await applyApprovalRequest(ctx.actor, { reference: input.reference, correlationId: ctx.correlationId });
  return { reference: applied.reference, requestStatus: applied.requestStatus, outcomes: applied.outcomes };
}

export async function rejectPendingChange(
  ctx: McpActorContext,
  input: { reference: string; itemId?: string; reason?: string },
) {
  requireHuman(ctx);
  const view = input.itemId
    ? await rejectApprovalItem(ctx.actor, {
        reference: input.reference,
        itemId: input.itemId,
        reason: input.reason ?? null,
        correlationId: ctx.correlationId,
      })
    : await rejectApprovalRequest(ctx.actor, {
        reference: input.reference,
        reason: input.reason ?? null,
        correlationId: ctx.correlationId,
      });
  return { reference: view.reference, status: view.status, itemCounts: view.itemCounts };
}

// ---------------------------------------------------------------------------
// Sales / marketing research (read-only)
// ---------------------------------------------------------------------------

const METHODOLOGY =
  'Sales semantics follow the BMS sales report: cancelled orders excluded; net sales = realised (DELIVERED/EXCHANGED) line totals; units = summed line quantities on non-cancelled orders.';

export async function getSalesSummary(
  ctx: McpActorContext,
  input: RangeInput & { storeId?: string; channel?: string; categoryId?: string },
) {
  requireAnyStorePermission(ctx, 'reports.sales.view');
  const range = dateRange(input);
  const filters = scopedFilters(ctx, input);
  const byChannel = await salesByChannel(filters, range);
  return {
    range,
    methodology: METHODOLOGY,
    headline: byChannel.headline,
    byChannel: byChannel.table.rows,
    totals: byChannel.table.totals,
  };
}

export async function getProductSales(
  ctx: McpActorContext,
  input: RangeInput & { productId?: string; variant?: boolean; storeId?: string; channel?: string; limit?: number },
) {
  requireAnyStorePermission(ctx, 'reports.sales.view');
  const range = dateRange(input);
  const filters = scopedFilters(ctx, input);
  const variant = Boolean(input.productId) || Boolean(input.variant);

  let skus: Set<string> | null = null;
  if (input.productId) {
    requireGlobalPermission(ctx.actor, 'products.view');
    const product = await getProductDetail(input.productId, ctx.actor);
    skus = new Set([product.baseSku, ...product.variants.map((v) => v.sku)]);
  }

  const current = await salesByProduct(filters, range, variant);
  let rows = current.table.rows as Array<Record<string, unknown>>;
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
  let prevRows = previous.table.rows as Array<Record<string, unknown>>;
  if (skus) prevRows = prevRows.filter((row) => skus!.has(String(row.sku)));
  const sum = (list: Array<Record<string, unknown>>, key: string) =>
    list.reduce((acc, row) => acc + Number(row[key] ?? 0), 0);

  return {
    range,
    methodology: METHODOLOGY,
    rows: rows.slice(0, Math.min(Math.max(1, input.limit ?? 50), 200)),
    comparison: {
      currentUnits: sum(rows, 'units'),
      currentNetSales: sum(rows, 'netSales').toFixed(2),
      previousUnits: sum(prevRows, 'units'),
      previousNetSales: sum(prevRows, 'netSales').toFixed(2),
    },
  };
}

export async function getRegionalDemand(
  ctx: McpActorContext,
  input: RangeInput & { productId?: string; groupBy?: 'district' | 'upazila'; storeId?: string; channel?: string },
) {
  requireAnyStorePermission(ctx, 'reports.sales.view');
  const range = dateRange(input);
  const filters = scopedFilters(ctx, input);
  const rows = await getRegionalProductDemand(filters, range, {
    productId: input.productId ?? null,
    groupBy: input.groupBy ?? 'district',
  });
  return {
    range,
    methodology: `${METHODOLOGY} Regions come from the delivery district/upazila snapshot on each order; no customer names, phones, or addresses are exposed.`,
    rows,
  };
}

export async function getMarketingRecommendations(
  ctx: McpActorContext,
  input: RangeInput & { limit?: number },
) {
  requireAnyStorePermission(ctx, 'reports.sales.view');
  const range = dateRange(input);
  const filters = scopedFilters(ctx, {});
  const limit = Math.min(Math.max(1, input.limit ?? 5), 10);

  const [byVariant, regional] = await Promise.all([
    salesByProduct(filters, range, true),
    getRegionalProductDemand(filters, range, { groupBy: 'district' }),
  ]);
  const topRows = (byVariant.table.rows as Array<Record<string, unknown>>)
    .filter((row) => Number(row.netSales ?? 0) > 0)
    .slice(0, limit);

  const recommendations = [];
  for (const row of topRows) {
    const sku = String(row.sku);
    const productId = await resolveProductIdBySku(sku);
    let readiness: { hasPrimaryImage: boolean; hasDescription: boolean; availableUnits: number | null } = {
      hasPrimaryImage: false,
      hasDescription: false,
      availableUnits: null,
    };
    if (productId) {
      const [detail, inventory] = await Promise.all([
        getProductDetail(productId, ctx.actor).catch(() => null),
        getProductInventoryView(ctx.actor, productId).catch(() => null),
      ]);
      readiness = {
        hasPrimaryImage: Boolean(detail?.primaryImage),
        hasDescription: Boolean(detail?.description?.trim()),
        availableUnits: inventory?.hasInventoryScope ? inventory.figures.available.visible : null,
      };
    }
    recommendations.push({
      product: row.product,
      sku,
      variant: row.variant ?? null,
      unitsSold: Number(row.units ?? 0),
      realisedNetSales: String(row.netSales ?? '0'),
      readiness,
      reasons: [
        `Top realised seller in ${range.from}..${range.to}`,
        readiness.hasPrimaryImage ? 'Has a primary image' : 'Missing a primary image — fix before promoting',
        readiness.hasDescription ? 'Has product copy' : 'Missing description — prepare content before promoting',
        readiness.availableUnits === null
          ? 'Stock not visible to this actor'
          : readiness.availableUnits > 0
            ? `${readiness.availableUnits} units available in visible stores`
            : 'No available stock in visible stores — do not promote yet',
      ],
      suggestedAngle: readiness.hasPrimaryImage && readiness.hasDescription && (readiness.availableUnits ?? 0) > 0
        ? 'Sales campaign using the existing primary image and product copy'
        : 'Prepare content/media and confirm stock first, then promote',
    });
  }

  return {
    range,
    methodology: METHODOLOGY,
    topRegions: regional.slice(0, 3),
    recommendations,
    limitations: [
      'No advertising platform data is integrated: no ROAS, conversion, or campaign performance claims are made.',
      'Recommendations are advisory only; nothing is published and no budget is spent.',
      'Stock figures cover only stores this actor may view inventory in.',
    ],
  };
}

// ---------------------------------------------------------------------------
// Purchasing / replenishment (read-only)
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
  requireAnyStorePermission(ctx, 'reports.purchases.view');
  const windowDays = Math.min(Math.max(1, input.windowDays ?? 30), 180);
  const safetyDays = Math.min(Math.max(0, input.safetyDays ?? 7), 90);
  const range = dateRange({ to: businessDateKey(new Date()) });
  const byVariant = await salesByProduct(scopedFilters(ctx, {}), range, true);
  const allRows = byVariant.table.rows as Array<Record<string, unknown>>;

  const candidates: { productId: string; sku: string; label: string }[] = [];
  if (input.productId) {
    const product = await getProductDetail(input.productId, ctx.actor);
    candidates.push({ productId: product.id, sku: product.baseSku, label: product.title });
  } else {
    const limit = Math.min(Math.max(1, input.limit ?? 10), 25);
    for (const row of allRows) {
      if (candidates.length >= limit) break;
      if (Number(row.units ?? 0) <= 0) continue;
      const productId = await resolveProductIdBySku(String(row.sku));
      if (productId && !candidates.some((c) => c.productId === productId)) {
        candidates.push({ productId, sku: String(row.sku), label: String(row.product) });
      }
    }
  }

  const recommendations = [];
  for (const candidate of candidates) {
    const [detail, inventory, history] = await Promise.all([
      getProductDetail(candidate.productId, ctx.actor),
      getProductInventoryView(ctx.actor, candidate.productId).catch(() => null),
      getProductPurchaseHistory(candidate.productId),
    ]);
    const productSkus = new Set([detail.baseSku, ...detail.variants.map((v) => v.sku)]);
    const demandUnits = allRows
      .filter((row) => productSkus.has(String(row.sku)))
      .reduce((acc, row) => acc + Number(row.units ?? 0), 0);
    const dailyDemand = demandUnits / windowDays;

    const dates = [...new Set(history.flatMap((h) => h.purchaseDates))].sort();
    const gaps: number[] = [];
    for (let i = 1; i < dates.length; i += 1) {
      gaps.push(Math.round((Date.parse(dates[i]) - Date.parse(dates[i - 1])) / 86_400_000));
    }
    const estimatedLead = median(gaps);
    const leadTimeDays = input.leadTimeDays ?? (estimatedLead ? Math.min(Math.max(estimatedLead, 3), 90) : 14);
    const leadSource = input.leadTimeDays ? 'caller-provided' : estimatedLead ? 'estimated from purchase history' : 'default assumption (no replenishment profile exists yet)';

    const available = inventory?.hasInventoryScope ? inventory.figures.available.visible : 0;
    const incoming = inventory?.hasInventoryScope ? inventory.figures.incomingTransit.visible : 0;
    const outstanding = history.reduce((acc, h) => acc + h.outstandingQuantity, 0);
    const projected = available + incoming + outstanding;
    const forecastDemand = dailyDemand * leadTimeDays;
    const safetyStock = dailyDemand * safetyDays;
    const recommendedQuantity = Math.max(0, Math.ceil(forecastDemand + safetyStock - projected));
    const coverageDays = dailyDemand > 0 ? Math.round(projected / dailyDemand) : null;
    const confidence = dates.length >= 3 && windowDays >= 28 ? 'high' : dates.length >= 1 ? 'medium' : 'low';

    recommendations.push({
      productId: candidate.productId,
      product: candidate.label,
      baseSku: detail.baseSku,
      recentDemandUnits: demandUnits,
      dailyDemand: Number(dailyDemand.toFixed(2)),
      availableUnits: inventory?.hasInventoryScope ? available : null,
      incomingTransitUnits: inventory?.hasInventoryScope ? incoming : null,
      outstandingPurchaseUnits: outstanding,
      projectedStockPosition: projected,
      estimatedCoverageDays: coverageDays,
      leadTimeDays,
      leadTimeSource: leadSource,
      safetyDays,
      suggestedQuantity: recommendedQuantity,
      confidence,
      vendors: [...new Set(history.flatMap((h) => h.vendors))],
      formula: 'max(0, forecast demand during lead time + safety stock − projected stock position)',
      reason:
        recommendedQuantity > 0
          ? `Demand of ~${dailyDemand.toFixed(1)}/day covers stock in ${coverageDays ?? '?'} days; ordering ${recommendedQuantity} keeps supply through lead time plus safety stock.`
          : 'Projected stock (on hand + in transit + outstanding purchases) covers forecast demand plus safety stock.',
    });
  }

  return {
    range,
    windowDays,
    safetyDays,
    methodology:
      'Recommendation-only. BMS has no lead-time/MOQ/safety-stock profile fields yet, so lead time is estimated from purchase-date gaps when available and otherwise defaults to a labelled 14-day assumption. Create purchase orders in BMS manually.',
    recommendations,
  };
}

// ---------------------------------------------------------------------------
// Stock + racks
// ---------------------------------------------------------------------------

function visibleBuckets(figures: { available: { visible: number }; booked: { visible: number }; incomingTransit: { visible: number }; outgoingTransit: { visible: number }; damaged: { visible: number }; complete: { visible: number }; lost: { visible: number }; inAir: { visible: number }; lostInAir: { visible: number } }) {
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
  // inventory.view is STORE-scoped: the view itself resolves which stores
  // the actor may read inventory in and reports hasInventoryScope=false
  // when there are none.
  const view = await getProductInventoryView(ctx.actor, input.productId);
  if (!view) throw new NotFoundError('Product');
  if (!view.hasInventoryScope) {
    throw new ForbiddenError('This actor has no inventory visibility in any store for this product.');
  }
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
    note: 'Figures cover only stores this actor may view inventory in.',
  };
}

export async function getRackLocation(
  ctx: McpActorContext,
  input: { storeId: string; productId?: string; variantId?: string; stockItemId?: string },
) {
  let stockItemId = input.stockItemId;
  if (!stockItemId) {
    if (!input.productId) throw new ValidationError('Provide stockItemId, or productId with variantId.');
    requireGlobalPermission(ctx.actor, 'products.view');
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
  const details = await getVariantRackDetails(ctx.actor, input.storeId, stockItemId);
  return {
    storeId: input.storeId,
    stockItem: details.stockItem,
    racks: details.racks,
  };
}
