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
                    select: { attributeValueId: true, attributeValue: { select: { value: true } } },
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
