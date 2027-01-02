import 'server-only';

import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { DomainError, ForbiddenError, ValidationError } from '@/lib/errors';
import { getRegisteredProviderForMaintenance } from '@/integrations/courier';

import type { CourierLabelItem } from '@/features/pos/domain/courier-label-layout';
import { hasStoreAccess } from '@/lib/auth/authorize';
import { assignedStoreIds } from '@/lib/auth/session';
import { type SessionUser } from '@/lib/auth/session';
import { ORDER_SEQUENCE_ORDER_BY, orderSequenceCursorWhere } from '@/features/orders/domain/order-sequence';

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
      submittedAt: true,
      cancelledAt: true,
    },
  },
  lines: {
    orderBy: [{ position: 'asc' }, { id: 'asc' }],
    // The historical selling prices stored on the order line — never the
    // current product or variant price.
    select: { sku: true, quantity: true, unitPrice: true, lineTotal: true },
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
  /** Courier booking date (`consignment.submittedAt`), ISO string or null. */
  bookedAt: string | null;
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
    bookedAt: consignment.submittedAt ? consignment.submittedAt.toISOString() : null,
    items: order.lines.map((line) => ({
      sku: line.sku,
      quantity: line.quantity,
      unitPrice: line.unitPrice.toFixed(2),
      lineTotal: line.lineTotal.toFixed(2),
    })),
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

/**
 * Loads one courier-label batch inside a single store.
 *
 * `storeId` is an authorization boundary, not a preference: the batch is
 * rejected as a whole unless every order belongs to that store (and the caller
 * has access to it), so a multi-store account can never print a job that mixes
 * stores even when each order is individually accessible.
 */
async function loadPrintableOrders(orderIds: string[], user: SessionUser, storeId: string): Promise<LabelOrder[]> {
  if (orderIds.length === 0 || orderIds.length > 25 || new Set(orderIds).size !== orderIds.length) {
    throw new ValidationError('Load between 1 and 25 unique orders per courier-label batch.');
  }
  if (!storeId) {
    throw new ValidationError('Select one store for the courier-label batch.');
  }
  const storeCondition = accessibleStoreWhere(user, storeId);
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
    throw new DomainError('One or more selected orders are no longer eligible for courier-label printing or belong to a different store. Return to the selection and refresh the list.', 'COURIER_LABEL_ORDERS_CHANGED');
  }
  const byId = new Map(rows.map((order) => [order.id, order]));
  return orderIds.map((id) => byId.get(id)!).filter(Boolean);
}

export async function loadCourierInvoicePrintRows(
  orderIds: string[],
  user: SessionUser,
  brandName: string,
  storeId: string,
): Promise<CourierInvoicePrintRow[]> {
  const orders = await loadPrintableOrders(orderIds, user, storeId);
  return orders.map((order) => toPrintRow(order, brandName));
}

/**
 * Resolves the complete selected set of a bulk courier-label print job into
 * the canonical order sequence (createdAt asc, orderDate asc, id asc) on the
 * server, so the printed output never depends on the order in which
 * checkboxes were ticked or search results happened to be displayed.
 *
 * The whole selection is validated against the same store and print
 * eligibility rules the per-batch loader enforces (exact store scope,
 * printable status, non-cancelled order, active non-cancelled consignment
 * with a non-empty consignment id) — one ineligible order fails the whole
 * job with the same `COURIER_LABEL_ORDERS_CHANGED` signal, preserving the
 * established no-partial-print behavior. There is deliberately no selection
 * size cap here; the per-batch loading cap is a separate, unchanged rule.
 */
export async function orderCourierLabelPrintIds(
  orderIds: string[],
  user: SessionUser,
  storeId: string,
): Promise<string[]> {
  if (orderIds.length === 0 || new Set(orderIds).size !== orderIds.length) {
    throw new ValidationError('Select unique orders for the courier-label print job.');
  }
  if (!storeId) {
    throw new ValidationError('Select one store for the courier-label print job.');
  }
  const storeCondition = accessibleStoreWhere(user, storeId);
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
    select: { id: true },
    orderBy: ORDER_SEQUENCE_ORDER_BY,
  });
  if (rows.length !== orderIds.length) {
    throw new DomainError('One or more selected orders are no longer eligible for courier-label printing or belong to a different store. Return to the selection and refresh the list.', 'COURIER_LABEL_ORDERS_CHANGED');
  }
  return rows.map((row) => row.id);
}

/** Deterministic cursor for the Print-all sweep (canonical order sequence). */
export type PrintAllCursor = { createdAt: Date; orderDate: Date; id: string };

/**
 * Print-all eligibility bookkeeping for one store: every READY_TO_DISPATCH
 * order with an active saved consignment ID is eligible; the rest of the
 * READY_TO_DISPATCH queue is excluded (counted, never printed).
 */
export async function countReadyToDispatchPrintable(
  user: SessionUser,
  storeId: string,
): Promise<{ eligible: number; excluded: number }> {
  const storeCondition = accessibleStoreWhere(user, storeId);
  const scope: Prisma.OrderWhereInput = {
    AND: [
      { status: 'READY_TO_DISPATCH' },
      { cancelledAt: null },
      ...(storeCondition ? [storeCondition] : []),
    ],
  };
  const [total, eligible] = await Promise.all([
    prisma.order.count({ where: scope }),
    prisma.order.count({ where: { AND: [scope, printableConsignmentWhere()] } }),
  ]);
  return { eligible, excluded: Math.max(0, total - eligible) };
}

/**
 * One deterministic page of the complete Print-all eligible set. Callers walk
 * the cursor to exhaustion; the order of ids is the canonical order sequence
 * (`createdAt asc, orderDate asc, id asc`) no matter how the batches are
 * loaded concurrently, and `limit` bounds each request so large queues never
 * load into memory at once. The cursor carries all three ordering fields, so
 * pagination neither repeats nor skips orders when timestamps are equal.
 */
export async function listReadyToDispatchPrintableIds(
  user: SessionUser,
  storeId: string,
  options: { cursor?: PrintAllCursor; limit?: number } = {},
): Promise<{ ids: string[]; nextCursor: PrintAllCursor | null }> {
  const limit = Math.min(Math.max(Math.trunc(options.limit ?? 200), 1), 500);
  const storeCondition = accessibleStoreWhere(user, storeId);
  const cursor = options.cursor;
  const rows = await prisma.order.findMany({
    where: {
      AND: [
        { status: 'READY_TO_DISPATCH' },
        { cancelledAt: null },
        printableConsignmentWhere(),
        ...(storeCondition ? [storeCondition] : []),
        ...(cursor ? [orderSequenceCursorWhere(cursor) satisfies Prisma.OrderWhereInput] : []),
      ],
    },
    orderBy: ORDER_SEQUENCE_ORDER_BY,
    select: { id: true, createdAt: true, orderDate: true },
    take: limit,
  });
  const last = rows.at(-1);
  return {
    ids: rows.map((row) => row.id),
    nextCursor: rows.length === limit && last ? { createdAt: last.createdAt, orderDate: last.orderDate, id: last.id } : null,
  };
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
