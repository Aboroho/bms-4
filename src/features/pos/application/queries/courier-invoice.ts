import 'server-only';

import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { DomainError, ForbiddenError, ValidationError } from '@/lib/errors';
import { getRegisteredProviderForMaintenance } from '@/integrations/courier';

import type { CourierLabelItem } from '@/features/pos/domain/courier-label-layout';
import { hasStoreAccess } from '@/lib/auth/authorize';
import { assignedStoreIds } from '@/lib/auth/session';
import { type SessionUser } from '@/lib/auth/session';

const COURIER_LABEL_PAGE_SIZE = 20;
const COURIER_LABEL_SELECTION_STATUSES = ['READY_TO_DISPATCH', 'PACKAGED'] as const;
const PRINTABLE_STATUSES = ['READY_TO_DISPATCH', 'PACKAGED', 'DISPATCHED'] as const;

const LABEL_ORDER_SELECT = {
  id: true,
  code: true,
  status: true,
  courierStatus: true,
  storeId: true,
  store: { select: { name: true } },
  customerName: true,
  customerPhone: true,
  deliveryAddress: true,
  deliveryUpazila: true,
  deliveryDistrict: true,
  consignment: {
    select: {
      provider: true,
      consignmentId: true,
      codAmount: true,
      cancelledAt: true,
    },
  },
  lines: {
    orderBy: [{ position: 'asc' }, { id: 'asc' }],
    select: { sku: true, quantity: true },
  },
} satisfies Prisma.OrderSelect;

type LabelOrder = Prisma.OrderGetPayload<{ select: typeof LABEL_ORDER_SELECT }>;

export type CourierInvoicePrintRow = {
  id: string;
  code: string;
  status: string;
  storeName: string;
  brandName: string;
  customerName: string;
  customerPhone: string | null;
  customerAddress: string;
  courierName: string;
  consignmentId: string;
  codAmount: string;
  items: CourierLabelItem[];
};

export type CourierInvoiceOrderSummary = {
  id: string;
  code: string;
  createdAt: string;
  customerName: string;
  customerPhone: string | null;
  storeId: string;
  storeName: string;
  courierName: string;
  consignmentId: string;
  codAmount: string;
  itemCount: number;
};

function courierName(providerId: string): string {
  try {
    return getRegisteredProviderForMaintenance(providerId).info.name;
  } catch {
    return providerId;
  }
}

function labelAddress(order: Pick<LabelOrder, 'deliveryAddress' | 'deliveryUpazila' | 'deliveryDistrict'>): string {
  return [order.deliveryAddress, order.deliveryUpazila, order.deliveryDistrict]
    .map((part) => part?.trim())
    .filter((part): part is string => Boolean(part))
    .join(', ');
}

function toPrintRow(order: LabelOrder, brandName: string): CourierInvoicePrintRow {
  const consignment = order.consignment;
  const consignmentId = consignment?.consignmentId?.trim();
  if (!consignment || !consignmentId || consignment.cancelledAt || order.courierStatus === 'CANCELLED') {
    throw new DomainError('This order no longer has an active courier consignment ID to print.', 'COURIER_LABEL_UNAVAILABLE');
  }
  return {
    id: order.id,
    code: order.code,
    status: order.status,
    storeName: order.store.name,
    brandName: brandName.trim() || order.store.name,
    customerName: order.customerName,
    customerPhone: order.customerPhone,
    customerAddress: labelAddress(order),
    courierName: courierName(consignment.provider),
    consignmentId,
    codAmount: consignment.codAmount.toFixed(2),
    items: order.lines.map((line) => ({ sku: line.sku, quantity: line.quantity })),
  };
}

function accessibleStoreWhere(user: SessionUser, storeId: string | null): Prisma.OrderWhereInput | null {
  if (storeId) {
    if (!hasStoreAccess(user, storeId)) throw new ForbiddenError('You do not have access to that store.');
    return { storeId };
  }
  if (user.isSuperAdmin) return null;
  return { storeId: { in: assignedStoreIds(user).length > 0 ? assignedStoreIds(user) : ['__no_access__'] } };
}

function printableConsignmentWhere(): Prisma.OrderWhereInput {
  return {
    courierStatus: { not: 'CANCELLED' },
    consignment: {
      is: {
        consignmentId: { not: null, notIn: [''] },
        cancelledAt: null,
      },
    },
  };
}

export async function searchCourierInvoiceOrders(
  user: SessionUser,
  input: { query: string; storeId: string | null; page: number },
): Promise<{ rows: CourierInvoiceOrderSummary[]; page: number; pageSize: number; total: number; totalPages: number }> {
  const storeCondition = accessibleStoreWhere(user, input.storeId);
  const query = input.query.trim();
  const where: Prisma.OrderWhereInput = {
    AND: [
      { status: { in: [...COURIER_LABEL_SELECTION_STATUSES] } },
      { cancelledAt: null },
      printableConsignmentWhere(),
      ...(storeCondition ? [storeCondition] : []),
      ...(query ? [{
        OR: [
          { code: { contains: query, mode: 'insensitive' } },
          { customerName: { contains: query, mode: 'insensitive' } },
          { customerPhone: { contains: query, mode: 'insensitive' } },
          { customerAltPhone: { contains: query, mode: 'insensitive' } },
          { consignment: { is: { consignmentId: { contains: query, mode: 'insensitive' } } } },
        ],
      } satisfies Prisma.OrderWhereInput] : []),
    ],
  };
  const [orders, total] = await Promise.all([
    prisma.order.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      skip: (input.page - 1) * COURIER_LABEL_PAGE_SIZE,
      take: COURIER_LABEL_PAGE_SIZE,
      select: {
        id: true,
        code: true,
        createdAt: true,
        customerName: true,
        customerPhone: true,
        storeId: true,
        store: { select: { name: true } },
        consignment: { select: { provider: true, consignmentId: true, codAmount: true } },
        lines: { select: { quantity: true } },
      },
    }),
    prisma.order.count({ where }),
  ]);

  const rows = orders.flatMap((order): CourierInvoiceOrderSummary[] => {
    const consignmentId = order.consignment?.consignmentId?.trim();
    if (!order.consignment || !consignmentId) return [];
    return [{
      id: order.id,
      code: order.code,
      createdAt: order.createdAt.toISOString(),
      customerName: order.customerName,
      customerPhone: order.customerPhone,
      storeId: order.storeId,
      storeName: order.store.name,
      courierName: courierName(order.consignment.provider),
      consignmentId,
      codAmount: order.consignment.codAmount.toFixed(2),
      itemCount: order.lines.reduce((count, line) => count + line.quantity, 0),
    }];
  });

  return {
    rows,
    page: input.page,
    pageSize: COURIER_LABEL_PAGE_SIZE,
    total,
    totalPages: Math.max(1, Math.ceil(total / COURIER_LABEL_PAGE_SIZE)),
  };
}

async function loadPrintableOrders(orderIds: string[], user: SessionUser): Promise<LabelOrder[]> {
  if (orderIds.length === 0 || orderIds.length > 25 || new Set(orderIds).size !== orderIds.length) {
    throw new ValidationError('Load between 1 and 25 unique orders per courier-label batch.');
  }
  const storeCondition = accessibleStoreWhere(user, null);
  const rows = await prisma.order.findMany({
    where: {
      AND: [
        { id: { in: orderIds } },
        { status: { in: [...PRINTABLE_STATUSES] } },
        { cancelledAt: null },
        printableConsignmentWhere(),
        ...(storeCondition ? [storeCondition] : []),
      ],
    },
    select: LABEL_ORDER_SELECT,
  });
  if (rows.length !== orderIds.length) {
    throw new DomainError('One or more selected orders are no longer eligible for courier-label printing. Return to the selection and refresh the list.', 'COURIER_LABEL_ORDERS_CHANGED');
  }
  const byId = new Map(rows.map((order) => [order.id, order]));
  return orderIds.map((id) => byId.get(id)!).filter(Boolean);
}

export async function loadCourierInvoicePrintRows(
  orderIds: string[],
  user: SessionUser,
  brandName: string,
): Promise<CourierInvoicePrintRow[]> {
  const orders = await loadPrintableOrders(orderIds, user);
  return orders.map((order) => toPrintRow(order, brandName));
}

export async function loadSingleCourierInvoicePrintRow(
  orderId: string,
  user: SessionUser,
  brandName: string,
): Promise<CourierInvoicePrintRow | null> {
  const storeCondition = accessibleStoreWhere(user, null);
  const order = await prisma.order.findFirst({
    where: {
      AND: [
        { id: orderId },
        { status: { in: [...PRINTABLE_STATUSES] } },
        { cancelledAt: null },
        printableConsignmentWhere(),
        ...(storeCondition ? [storeCondition] : []),
      ],
    },
    select: LABEL_ORDER_SELECT,
  });
  if (!order || !order.consignment?.consignmentId?.trim() || order.consignment.cancelledAt) return null;
  return toPrintRow(order, brandName);
}
