import 'server-only';
import { Prisma } from '@prisma/client';
import type { PurchaseStatus } from '@prisma/client';
import { prisma } from '@/lib/db';
import { ForbiddenError, NotFoundError } from '@/lib/errors';
import { PRODUCT_ATTRIBUTE_IMAGE_SELECT } from '@/features/catalogue/shared';
import { hasStoreAccess } from '@/lib/auth/authorize';
import { type SessionUser } from '@/lib/auth/session';


export async function getPurchaseDetail(id: string, user?: SessionUser) {
  // One read: the projection below already carries storeId, so the store
  // authorization runs on the loaded row instead of a preliminary point read
  // (§6 audit — the probe showed two Purchase queries per detail render).
  // Error precedence is unchanged: not-found first, then forbidden.
  const purchase = await prisma.purchase.findUnique({
    where: { id },
    select: {
      id: true,
      code: true,
      status: true,
      storeId: true,
      purchaseDate: true,
      vendorId: true,
      vendor: { select: { id: true, name: true } },
      vendorName: true,
      vendorContactPerson: true,
      vendorPhone: true,
      vendorEmail: true,
      vendorAddress: true,
      invoiceNo: true,
      declaredTotal: true,
      extraCharge: true,
      note: true,
      version: true,
      createdAt: true,
      createdByName: true,
      completedAt: true,
      completedByName: true,
      store: { select: { id: true, name: true } },
      lines: {
        orderBy: { position: 'asc' },
        select: {
          id: true,
          stockItemId: true,
          orderedQuantity: true,
          receivedQuantity: true,
          lostQuantity: true,
          extraReceivedQuantity: true,
          unitCost: true,
          snapshotTitle: true,
          snapshotSku: true,
          snapshotVariantLabel: true,
          stockItem: {
            select: {
              productId: true,
              imageUrl: true,
              currentCost: true,
              variant: {
                select: {
                  attributes: {
                    orderBy: { attributeValue: { attribute: { position: 'asc' } } },
                    // attributeId lets the shared purchase sorter project each
                    // value onto the product's generation precedence.
                    select: { attributeId: true, attributeValueId: true, attributeValue: { select: { value: true } } },
                  },
                  imageUrl: true,
                },
              },
              product: {
                select: {
                  title: true,
                  baseSku: true,
                  primaryImage: true,
                  attributes: {
                    orderBy: { attribute: { position: 'asc' } },
                    select: PRODUCT_ATTRIBUTE_IMAGE_SELECT,
                  },
                  category: { select: { name: true } },
                  brand: { select: { name: true } },
                },
              },
            },
          },
        },
      },
      receipts: {
        orderBy: { receivedAt: 'desc' },
        select: {
          id: true,
          code: true,
          receivedAt: true,
          note: true,
          receivedByName: true,
          confirmedAt: true,
          confirmedById: true,
          confirmedByName: true,
          deletedAt: true,
          deletedByName: true,
          deleteReason: true,
          store: { select: { name: true } },
          lines: {
            select: {
              id: true,
              purchaseLineId: true,
              quantity: true,
              isExtraReceived: true,
              stockItemId: true,
              unitCost: true,
              lineTotal: true,
              snapshotSku: true,
              snapshotTitle: true,
              deletedAt: true,
              deletedByName: true,
              deleteReason: true,
              inventoryMovements: { select: { id: true, quantity: true, reversesMovementId: true } },
            },
          },
        },
      },
    },
  });
  if (!purchase) throw new NotFoundError('Purchase');
  if (user && !hasStoreAccess(user, purchase.storeId)) throw new ForbiddenError('You do not have access to this purchase\'s store.');
  return purchase;
}

export async function listPurchases(params: {
  q?: string;
  status?: PurchaseStatus | 'ALL';
  storeId?: string | null;
  vendorId?: string | null;
  page: number;
  pageSize: number;
}) {
  const where: Prisma.PurchaseWhereInput = {
    ...(params.storeId ? { storeId: params.storeId } : {}),
    ...(params.vendorId ? { vendorId: params.vendorId } : {}),
    ...(params.status && params.status !== 'ALL' ? { status: params.status } : {}),
    ...(params.q
      ? { OR: [{ code: { contains: params.q, mode: 'insensitive' } }, { vendorName: { contains: params.q, mode: 'insensitive' } }, { invoiceNo: { contains: params.q, mode: 'insensitive' } }] }
      : {}),
  };
  const [rows, total] = await Promise.all([
    prisma.purchase.findMany({
      where,
      skip: (params.page - 1) * params.pageSize,
      take: params.pageSize,
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        code: true,
        status: true,
        purchaseDate: true,
        vendorName: true,
        declaredTotal: true,
        extraCharge: true,
        store: { select: { name: true } },
        _count: { select: { lines: true } },
        lines: { select: { orderedQuantity: true, receivedQuantity: true, lostQuantity: true, extraReceivedQuantity: true } },
      },
    }),
    prisma.purchase.count({ where }),
  ]);
  return { rows, total };
}

/**
 * Per-product purchase history for replenishment analysis (read-only).
 * Outstanding quantity follows the purchase policy identity on each line:
 * outstanding = ordered − received − lost (extra receipts stay outside it),
 * summed over non-cancelled purchases. Dates are purchase-document dates —
 * usable as a lead-time hint only when several receipts exist.
 */
export async function getProductPurchaseHistory(productId: string) {
  const [lines, productExists] = await Promise.all([
    prisma.purchaseLine.findMany({
      where: {
        stockItem: { productId },
        purchase: { status: { not: 'CANCELLED' } },
      },
      orderBy: { purchase: { purchaseDate: 'desc' } },
      select: {
        stockItemId: true,
        orderedQuantity: true,
        receivedQuantity: true,
        lostQuantity: true,
        purchase: {
          select: {
            id: true,
            code: true,
            status: true,
            purchaseDate: true,
            completedAt: true,
            vendorName: true,
            storeId: true,
            // Lead time is a COMPLETED receiving event: only confirmed
            // receipts count; drafts are intent, not arrival.
            receipts: { where: { confirmedAt: { not: null }, deletedAt: null }, select: { receivedAt: true }, orderBy: { receivedAt: 'asc' }, take: 1 },
          },
        },
      },
      take: 500,
    }),
    prisma.product.findUnique({ where: { id: productId }, select: { id: true } }),
  ]);
  if (!productExists) throw new NotFoundError('Product');

  const byStockItem = new Map<
    string,
    {
      stockItemId: string;
      outstandingQuantity: number;
      totalOrdered: number;
      totalReceived: number;
      lastPurchaseDate: string | null;
      lastCompletedAt: string | null;
      vendors: string[];
      purchaseDates: string[];
      receiptLeadDays: number[];
      lastReceiptAt: string | null;
    }
  >();
  for (const line of lines) {
    const entry = byStockItem.get(line.stockItemId) ?? {
      stockItemId: line.stockItemId,
      outstandingQuantity: 0,
      totalOrdered: 0,
      totalReceived: 0,
      lastPurchaseDate: null,
      lastCompletedAt: null,
      vendors: [],
      purchaseDates: [],
      receiptLeadDays: [],
      lastReceiptAt: null,
    };
    entry.outstandingQuantity += line.orderedQuantity - line.receivedQuantity - line.lostQuantity;
    entry.totalOrdered += line.orderedQuantity;
    entry.totalReceived += line.receivedQuantity;
    const purchaseDate = line.purchase.purchaseDate.toISOString();
    if (!entry.lastPurchaseDate || purchaseDate > entry.lastPurchaseDate) entry.lastPurchaseDate = purchaseDate;
    entry.purchaseDates.push(purchaseDate);
    const completedAt = line.purchase.completedAt?.toISOString() ?? null;
    if (completedAt && (!entry.lastCompletedAt || completedAt > entry.lastCompletedAt)) {
      entry.lastCompletedAt = completedAt;
    }
    const firstReceiptAt = line.purchase.receipts[0]?.receivedAt ?? null;
    if (firstReceiptAt) {
      const leadDays = Math.round((firstReceiptAt.getTime() - line.purchase.purchaseDate.getTime()) / 86_400_000);
      if (leadDays >= 0) entry.receiptLeadDays.push(leadDays);
      const receiptIso = firstReceiptAt.toISOString();
      if (!entry.lastReceiptAt || receiptIso > entry.lastReceiptAt) entry.lastReceiptAt = receiptIso;
    }
    if (line.purchase.vendorName && !entry.vendors.includes(line.purchase.vendorName)) {
      entry.vendors.push(line.purchase.vendorName);
    }
    byStockItem.set(line.stockItemId, entry);
  }
  return [...byStockItem.values()].map((entry) => ({
    ...entry,
    purchaseDates: entry.purchaseDates.slice(0, 20),
    receiptLeadDays: entry.receiptLeadDays.slice(0, 50),
  }));
}
