import 'server-only';
import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { NotFoundError } from '@/lib/errors';
import { normalizePhone } from '@/lib/validation/phone';
import { dec, money } from '@/lib/money';
import { can } from '@/lib/auth/authorize';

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
  /*
   * Revenue is the authoritative collectable amount, which lives in
   * OrderCollectable. PostgreSQL groups and sums it for the page's customers;
   * the numeric total is returned as a Decimal (never a binary float), so the
   * displayed value is exact and the same as a row-by-row sum.
   */
  /*
   * Revenue and last-order-date are folded in ONE grouped query over the same
   * page of customer ids. They used to be two separate statements — a raw
   * SUM over OrderCollectable joined to Order, plus a Prisma groupBy over Order
   * again — so every customer-list page scanned the Order rows of those 25
   * customers twice. On the benchmark dataset that was an extra round trip and a
   * second pass over the same orders.
   *
   * The two figures deliberately apply DIFFERENT rules, and that is preserved
   * exactly by the conditional aggregation below:
   *
   *   • revenue excludes cancelled, returned and damaged orders, and counts only
   *     orders that actually have an OrderCollectable row — an order without one
   *     contributes nothing, which is what the previous INNER JOIN did. The
   *     LEFT JOIN plus `SUM(...) FILTER (...)` reproduces this, because SUM
   *     ignores the NULLs a missing collectable produces;
   *   • last order date is ANY order, cancelled included — it still happened,
   *     and hiding it makes an active customer look dormant. It is therefore
   *     MAX over every order in the group, unfiltered by status.
   *
   * A customer whose orders are all excluded, or who has orders but no
   * collectable row, now comes back with a NULL total and is mapped to zero —
   * precisely what the previous "no row at all" path produced.
   *
   * When the page is empty there is nothing to aggregate, so no query runs at
   * all; the previous code still issued the order groupBy for an empty id list.
   * Every value is bound through `Prisma.sql`/`Prisma.join`, never interpolated.
   */
  const orderTotals = ids.length === 0
    ? []
    : await prisma.$queryRaw<Array<{ customerId: string; total: Prisma.Decimal | string | null; lastOrderDate: Date | null }>>(Prisma.sql`
        SELECT
          o."customerId" AS "customerId",
          SUM(oc."amount") FILTER (
            WHERE o."status" NOT IN (${Prisma.join(revenueStatuses.notIn.map((status) => Prisma.sql`${status}::"OrderStatus"`))})
          ) AS total,
          MAX(o."orderDate") AS "lastOrderDate"
        FROM "Order" o
        LEFT JOIN "OrderCollectable" oc ON oc."orderId" = o."id"
        WHERE o."customerId" IN (${Prisma.join(ids)})
        GROUP BY o."customerId"
      `);
  const revenueByCustomer = new Map<string, Prisma.Decimal>();
  const lastOrderByCustomer = new Map<string, Date | null>();
  for (const row of orderTotals) {
    revenueByCustomer.set(row.customerId, money(dec(row.total ?? 0)));
    lastOrderByCustomer.set(row.customerId, row.lastOrderDate ?? null);
  }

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
        totalPurchaseValue: revenueByCustomer.get(row.id) ?? money(dec(0)),
        // "Last order date" is any order, cancelled included — it still
        // happened, and hiding it makes an active customer look dormant.
        lastOrderDate: lastOrderByCustomer.get(row.id) ?? null,
        sharedPhoneCount: row.primaryPhone ? Math.max(0, (shared.get(row.primaryPhone) ?? 1) - 1) : 0,
      };
    }),
    total,
  };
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
      collectable: { select: { amount: true } },
      store: { select: { name: true } },
    },
  });
  return orders.map((order) => ({
    id: order.id,
    code: order.code,
    status: order.status,
    orderDate: order.orderDate,
    customerName: order.customerName,
    total: (order.collectable?.amount ?? 0).toString(),
    storeName: order.store.name,
  }));
}

/** Lightweight name lookup for route metadata. */
export async function getCustomerTitle(id: string): Promise<string | null> {
  const customer = await prisma.customer.findUnique({ where: { id }, select: { name: true } });
  return customer?.name ?? null;
}
