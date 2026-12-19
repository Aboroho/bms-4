import 'server-only';

import { Prisma } from '@prisma/client';
import { prisma, type Tx } from '@/lib/db';
import { withTransaction } from '@/lib/db-utils';
import { DomainError, NotFoundError, ValidationError } from '@/lib/errors';
import { nextDocumentNumber } from '@/lib/documents';
import { recordActivity } from '@/lib/activity';
import { normalizePhone } from '@/lib/validation/phone';
import type { CustomerInput } from '@/features/customers/schemas/customers.schema';
import type { SessionUser } from '@/lib/auth/session';

/**
 * Customers are matched by phone, but phones are deliberately NOT unique and
 * records are never auto-merged: two people can share a number, and staff must
 * choose the right profile. Search returns all matches with order history hints.
 */
export type CustomerMatch = {
  id: string;
  code: string;
  name: string;
  primaryPhone: string | null;
  altPhone: string | null;
  status: 'ACTIVE' | 'INACTIVE' | 'ARCHIVED';
  orderCount: number;
  lastOrderAt: Date | null;
  defaultAddress: { addressLine: string; district: string; upazila: string | null } | null;
  /** Every saved delivery point, so one phone shows all of its addresses. */
  addresses: Array<{ id: string; label: string | null; addressLine: string; district: string; upazila: string | null; isDefault: boolean }>;
};

export async function findCustomersByPhone(rawPhone: string): Promise<CustomerMatch[]> {
  const phone = normalizePhone(rawPhone) ?? rawPhone;
  if (!phone) return [];
  const customers = await prisma.customer.findMany({
    where: {
      OR: [{ primaryPhone: { startsWith: phone } }, { altPhone: { startsWith: phone } }, { primaryPhone: { contains: phone, mode: 'insensitive' } }],
      status: { not: 'ARCHIVED' },
    },
    take: 8,
    orderBy: { updatedAt: 'desc' },
    select: {
      id: true,
      code: true,
      name: true,
      primaryPhone: true,
      altPhone: true,
      status: true,
      addresses: {
        orderBy: [{ isDefault: 'desc' }, { updatedAt: 'desc' }],
        select: { id: true, label: true, addressLine: true, district: true, upazila: true, isDefault: true },
      },
      _count: { select: { orders: true } },
      orders: { take: 1, orderBy: { createdAt: 'desc' }, select: { createdAt: true } },
    },
  });
  return customers.map((customer) => ({
    id: customer.id,
    code: customer.code,
    name: customer.name,
    primaryPhone: customer.primaryPhone,
    altPhone: customer.altPhone,
    status: customer.status,
    orderCount: customer._count.orders,
    lastOrderAt: customer.orders[0]?.createdAt ?? null,
    defaultAddress: customer.addresses[0] ?? null,
    addresses: customer.addresses,
  }));
}

export async function getCustomer(id: string): Promise<CustomerMatch & { notes: string | null; email: string | null; addresses: Array<{ id: string; label: string | null; addressLine: string; district: string; upazila: string | null; isDefault: boolean }> }> {
  const customer = await prisma.customer.findUnique({
    where: { id },
    select: {
      id: true,
      code: true,
      name: true,
      primaryPhone: true,
      altPhone: true,
      email: true,
      notes: true,
      status: true,
      addresses: { orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }], select: { id: true, label: true, addressLine: true, district: true, upazila: true, isDefault: true } },
      _count: { select: { orders: true } },
      orders: { take: 1, orderBy: { createdAt: 'desc' }, select: { createdAt: true } },
    },
  });
  if (!customer) throw new NotFoundError('Customer');
  return {
    id: customer.id,
    code: customer.code,
    name: customer.name,
    primaryPhone: customer.primaryPhone,
    altPhone: customer.altPhone,
    email: customer.email,
    notes: customer.notes,
    status: customer.status,
    orderCount: customer._count.orders,
    lastOrderAt: customer.orders[0]?.createdAt ?? null,
    defaultAddress: customer.addresses[0] ?? null,
    addresses: customer.addresses,
  };
}

export async function createCustomer(user: SessionUser, input: CustomerInput, transaction?: Tx): Promise<{ id: string; code: string }> {
  const create = async (tx: Tx) => {
    const code = await nextDocumentNumber(tx, 'CUSTOMER');
    const customer = await tx.customer.create({
      data: {
        code,
        name: input.name,
        primaryPhone: input.primaryPhone,
        altPhone: input.altPhone,
        email: input.email,
        notes: input.notes,
        addresses: {
          create: input.addresses.map((address, index) => ({
            label: address.label,
            addressLine: address.addressLine,
            district: address.district,
            upazila: address.upazila,
            postCode: address.postCode,
            isDefault: address.isDefault || index === 0,
          })),
        },
      },
      select: { id: true, code: true },
    });
    await recordActivity(tx, user, {
      module: 'customers',
      action: 'CUSTOMER_CREATED',
      entityType: 'Customer',
      entityId: customer.id,
      entityRef: customer.code,
      afterData: { name: input.name, phone: input.primaryPhone },
    });
    return customer;
  };
  return transaction ? create(transaction) : withTransaction(create);
}

export async function updateCustomer(user: SessionUser, input: CustomerInput & { id: string }, transaction?: Tx): Promise<void> {
  const update = async (tx: Tx) => {
    const existing = await tx.customer.findUnique({ where: { id: input.id }, select: { id: true, name: true, primaryPhone: true, addresses: { select: { id: true } } } });
    if (!existing) throw new NotFoundError('Customer');
    const ownedAddressIds = new Set(existing.addresses.map((address) => address.id));
    const requestedAddressIds = input.addresses.map((address) => address.id).filter((id): id is string => Boolean(id));
    if (new Set(requestedAddressIds).size !== requestedAddressIds.length) {
      throw new ValidationError('A customer address may only be included once.');
    }
    if (requestedAddressIds.some((id) => !ownedAddressIds.has(id))) throw new NotFoundError('Customer address');
    if (existing.primaryPhone && existing.primaryPhone !== input.primaryPhone) {
      const hasOrders = await tx.order.count({ where: { customerId: existing.id } });
      if (hasOrders > 0) {
        // Historical orders keep their phone snapshot; the profile phone can change.
        await tx.customer.update({ where: { id: input.id }, data: { metadata: { phoneChangedAt: new Date().toISOString(), previousPhone: existing.primaryPhone } } });
      }
    }
    await tx.customer.update({
      where: { id: input.id },
      data: {
        name: input.name,
        primaryPhone: input.primaryPhone,
        altPhone: input.altPhone,
        email: input.email,
        notes: input.notes,
      },
    });
    const keepIds = input.addresses.map((address) => address.id).filter(Boolean) as string[];
    await tx.customerAddress.deleteMany({ where: { customerId: input.id, ...(keepIds.length ? { id: { notIn: keepIds } } : {}) } });
    for (const [index, address] of input.addresses.entries()) {
      if (address.id) {
        await tx.customerAddress.update({
          where: { id: address.id },
          data: { label: address.label, addressLine: address.addressLine, district: address.district, upazila: address.upazila, postCode: address.postCode, isDefault: address.isDefault || index === 0 },
        });
      } else {
        await tx.customerAddress.create({
          data: {
            customerId: input.id,
            label: address.label,
            addressLine: address.addressLine,
            district: address.district,
            upazila: address.upazila,
            postCode: address.postCode,
            isDefault: address.isDefault || index === 0,
          },
        });
      }
    }
    // Exactly one default address
    const addresses = await tx.customerAddress.findMany({ where: { customerId: input.id }, orderBy: { createdAt: 'asc' }, select: { id: true, isDefault: true } });
    const defaults = addresses.filter((address) => address.isDefault);
    if (defaults.length > 1) {
      for (const extra of defaults.slice(1)) {
        await tx.customerAddress.update({ where: { id: extra.id }, data: { isDefault: false } });
      }
    }
    await recordActivity(tx, user, {
      module: 'customers',
      action: 'CUSTOMER_UPDATED',
      entityType: 'Customer',
      entityId: input.id,
      entityRef: input.name,
      beforeData: { name: existing.name, phone: existing.primaryPhone },
      afterData: { name: input.name, phone: input.primaryPhone },
    });
  };
  if (transaction) await update(transaction);
  else await withTransaction(update);
}

export async function archiveCustomer(user: SessionUser, id: string, reason: string): Promise<void> {
  await withTransaction(async (tx) => {
    const customer = await tx.customer.findUnique({ where: { id }, select: { id: true, name: true, status: true } });
    if (!customer) throw new NotFoundError('Customer');
    if (customer.status === 'ARCHIVED') return;
    await tx.customer.update({ where: { id }, data: { status: 'ARCHIVED', archivedAt: new Date() } });
    await recordActivity(tx, user, { module: 'customers', action: 'CUSTOMER_ARCHIVED', entityType: 'Customer', entityId: id, entityRef: customer.name, reason });
  });
}

/**
 * Bulk status change from the customer list (spec 6.1).
 *
 * Every profile is written in one transaction so a bad id cannot leave the
 * batch half-done. Archiving stamps `archivedAt`; un-archiving clears it.
 * Inactive is a softer flag and leaves `archivedAt` alone.
 */
export async function bulkSetCustomerStatus(
  user: SessionUser,
  input: { ids: string[]; status: 'ACTIVE' | 'INACTIVE' | 'ARCHIVED'; reason?: string | null },
): Promise<{ updated: number }> {
  const ids = [...new Set(input.ids)].filter(Boolean);
  if (ids.length === 0) throw new ValidationError('Select at least one customer.');
  if (ids.length > 200) throw new ValidationError('Select at most 200 customers at a time.');

  return withTransaction(async (tx) => {
    const found = await tx.customer.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, status: true } });
    const changed = found.filter((customer) => customer.status !== input.status);
    if (changed.length === 0) return { updated: 0 };

    await tx.customer.updateMany({
      where: { id: { in: changed.map((customer) => customer.id) } },
      data: {
        status: input.status,
        archivedAt: input.status === 'ARCHIVED' ? new Date() : input.status === 'ACTIVE' ? null : undefined,
      },
    });
    await recordActivity(tx, user, {
      module: 'customers',
      action: 'CUSTOMER_STATUS_BULK',
      entityType: 'Customer',
      afterData: { status: input.status, ids: changed.map((customer) => customer.id) },
      reason: input.reason ?? null,
    });
    return { updated: changed.length };
  });
}

export async function restoreCustomer(user: SessionUser, id: string): Promise<void> {
  await withTransaction(async (tx) => {
    await tx.customer.update({ where: { id }, data: { status: 'ACTIVE', archivedAt: null } });
    await recordActivity(tx, user, { module: 'customers', action: 'CUSTOMER_RESTORED', entityType: 'Customer', entityId: id });
  });
}

export async function listCustomers(params: {
  q?: string;
  filterName?: string;
  filterPhone?: string;
  status?: 'ALL' | 'ACTIVE' | 'INACTIVE' | 'ARCHIVED';
  /** Active in last 30 / 90 days, none in 90 days, or never ordered. */
  activity?: string;
  from?: string;
  to?: string;
  page: number;
  pageSize: number;
}) {
  // "Total purchase value" and "Last order date" are about real sales, so
  // cancelled, returned and damaged orders are excluded from the money column
  // (spec 6.1).
  const revenueStatuses = { notIn: ['CANCELLED', 'RETURNED', 'DAMAGED'] as never[] };
  const activityWhere = (() => {
    const days = (count: number) => new Date(Date.now() - count * 24 * 60 * 60 * 1000);
    switch (params.activity) {
      case 'ACTIVE_30':
        return { orders: { some: { orderDate: { gte: days(30) } } } };
      case 'ACTIVE_90':
        return { orders: { some: { orderDate: { gte: days(90) } } } };
      case 'STALE_90':
        return { OR: [{ orders: { none: {} } }, { orders: { some: { orderDate: { lt: days(90) } } } }] };
      case 'NEVER':
        return { orders: { none: {} } };
      default:
        return {};
    }
  })();

  const where: Prisma.CustomerWhereInput = {
    AND: [
      params.q
        ? {
            OR: [
              { name: { contains: params.q, mode: 'insensitive' } },
              { code: { contains: params.q, mode: 'insensitive' } },
              { primaryPhone: { contains: params.q, mode: 'insensitive' } },
              { altPhone: { contains: params.q, mode: 'insensitive' } },
            ],
          }
        : {},
      params.filterName ? { name: { contains: params.filterName, mode: 'insensitive' } } : {},
      // Phone matches either the primary or the alternative number.
      params.filterPhone
        ? { OR: [{ primaryPhone: { contains: params.filterPhone, mode: 'insensitive' } }, { altPhone: { contains: params.filterPhone, mode: 'insensitive' } }] }
        : {},
      params.status && params.status !== 'ALL' ? { status: params.status } : {},
      activityWhere,
      params.from || params.to
        ? {
            orders: {
              some: {
                orderDate: {
                  ...(params.from ? { gte: new Date(`${params.from}T00:00:00.000Z`) } : {}),
                  ...(params.to ? { lte: new Date(`${params.to}T23:59:59.999Z`) } : {}),
                },
              },
            },
          }
        : {},
    ],
  };

  const [rows, total] = await Promise.all([
    prisma.customer.findMany({
      where,
      skip: (params.page - 1) * params.pageSize,
      take: params.pageSize,
      orderBy: { updatedAt: 'desc' },
      select: {
        id: true,
        code: true,
        name: true,
        primaryPhone: true,
        altPhone: true,
        status: true,
        addresses: { take: 1, where: { isDefault: true }, select: { district: true } },
        _count: { select: { orders: true } },
        updatedAt: true,
      },
    }),
    prisma.customer.count({ where }),
  ]);

  // Money and recency are aggregated in the database: a page of 25 customers
  // can easily own thousands of orders, so they must not all be pulled in.
  const ids = rows.map((row) => row.id);
  const [revenue, recency] = await Promise.all([
    prisma.order.groupBy({
      by: ['customerId'],
      where: { customerId: { in: ids }, status: revenueStatuses },
      _sum: { customerCollectable: true },
    }),
    prisma.order.groupBy({ by: ['customerId'], where: { customerId: { in: ids } }, _max: { orderDate: true } }),
  ]);
  const revenueByCustomer = new Map(revenue.map((entry) => [entry.customerId, Number(entry._sum.customerCollectable ?? 0)]));
  const lastOrderByCustomer = new Map(recency.map((entry) => [entry.customerId, entry._max.orderDate ?? null]));

  // Phones are deliberately not unique, so surface shared numbers instead of
  // silently merging people (spec 6.1 / BP-28).
  const phones = rows.map((row) => row.primaryPhone).filter((phone): phone is string => Boolean(phone));
  const shared = new Map<string, number>();
  if (phones.length > 0) {
    const counts = await prisma.customer.groupBy({
      by: ['primaryPhone'],
      where: { primaryPhone: { in: phones }, status: 'ACTIVE' },
      _count: { _all: true },
    });
    for (const count of counts) {
      if (count.primaryPhone) shared.set(count.primaryPhone, count._count._all);
    }
  }

  return {
    rows: rows.map((row) => {
      return {
        ...row,
        totalPurchaseValue: revenueByCustomer.get(row.id) ?? 0,
        // "Last order date" is any order, cancelled included — it still
        // happened, and hiding it makes an active customer look dormant.
        lastOrderDate: lastOrderByCustomer.get(row.id) ?? null,
        sharedPhoneCount: row.primaryPhone ? Math.max(0, (shared.get(row.primaryPhone) ?? 1) - 1) : 0,
      };
    }),
    total,
  };
}

/** Deletion is blocked when the customer has orders (financial history). */
export async function deleteCustomer(user: SessionUser, id: string, reason: string): Promise<void> {
  await withTransaction(async (tx) => {
    const customer = await tx.customer.findUnique({ where: { id }, select: { id: true, name: true, _count: { select: { orders: true } } } });
    if (!customer) throw new NotFoundError('Customer');
    if (customer._count.orders > 0) {
      throw new DomainError('This customer has orders and cannot be deleted. Archive the profile instead.', 'HAS_ORDERS');
    }
    await tx.customer.delete({ where: { id } });
    await recordActivity(tx, user, { module: 'customers', action: 'CUSTOMER_DELETED', entityType: 'Customer', entityId: id, entityRef: customer.name, reason });
  });
}

/**
 * Customer search for order entry.
 *
 * Matches a phone fragment (normalised, so "017" finds "01712345678"), a name,
 * or a customer code. Returns the same shape as the phone lookup so the order
 * form has one customer card to render.
 */
export async function searchCustomers(rawQuery: string): Promise<CustomerMatch[]> {
  const query = rawQuery.trim();
  if (query.length < 2) return [];
  const digits = normalizePhone(query);
  const conditions: Prisma.CustomerWhereInput[] = [
    { name: { contains: query, mode: 'insensitive' } },
    { code: { contains: query, mode: 'insensitive' } },
    { primaryPhone: { contains: query, mode: 'insensitive' } },
    { altPhone: { contains: query, mode: 'insensitive' } },
  ];
  // A normalised phone lets "8801712…" and "01712…" find the same person.
  if (digits && digits !== query) {
    conditions.push({ primaryPhone: { contains: digits, mode: 'insensitive' } }, { altPhone: { contains: digits, mode: 'insensitive' } });
  }

  const customers = await prisma.customer.findMany({
    where: { OR: conditions, status: { not: 'ARCHIVED' } },
    take: 10,
    orderBy: [{ updatedAt: 'desc' }],
    select: {
      id: true,
      code: true,
      name: true,
      primaryPhone: true,
      altPhone: true,
      status: true,
      addresses: {
        orderBy: [{ isDefault: 'desc' }, { updatedAt: 'desc' }],
        select: { id: true, label: true, addressLine: true, district: true, upazila: true, isDefault: true },
      },
      _count: { select: { orders: true } },
      orders: { take: 1, orderBy: { createdAt: 'desc' }, select: { createdAt: true } },
    },
  });

  return customers.map((customer) => ({
    id: customer.id,
    code: customer.code,
    name: customer.name,
    primaryPhone: customer.primaryPhone,
    altPhone: customer.altPhone,
    status: customer.status,
    orderCount: customer._count.orders,
    lastOrderAt: customer.orders[0]?.createdAt ?? null,
    defaultAddress: customer.addresses[0] ?? null,
    addresses: customer.addresses,
  }));
}

export type PendingOrderMatch = {
  id: string;
  code: string;
  status: string;
  orderDate: Date;
  customerName: string;
  total: string;
  storeName: string;
};

/**
 * Open orders already taken against a phone number.
 *
 * A customer who calls twice in a day is a duplicate-order risk: two parcels go
 * out, or stock is reserved twice for one sale. Order entry asks this before it
 * writes anything and lets staff jump to the existing order instead of taking a
 * second one by accident. Phone, not customer id, is the key — the first order
 * may not have created a profile at all.
 */
export async function pendingOrdersForPhone(rawPhone: string, excludeOrderId?: string): Promise<PendingOrderMatch[]> {
  const phone = normalizePhone(rawPhone);
  if (!phone || phone.length < 11) return [];
  const orders = await prisma.order.findMany({
    where: {
      customerPhone: phone,
      status: { in: ['PENDING', 'PRE_ORDER', 'ON_HOLD', 'CONFIRMED', 'READY_TO_DISPATCH', 'PACKAGED', 'DISPATCHED'] },
      ...(excludeOrderId ? { id: { not: excludeOrderId } } : {}),
    },
    orderBy: { createdAt: 'desc' },
    take: 5,
    select: {
      id: true,
      code: true,
      status: true,
      orderDate: true,
      customerName: true,
      customerCollectable: true,
      store: { select: { name: true } },
    },
  });
  return orders.map((order) => ({
    id: order.id,
    code: order.code,
    status: order.status,
    orderDate: order.orderDate,
    customerName: order.customerName,
    total: order.customerCollectable.toString(),
    storeName: order.store.name,
  }));
}
