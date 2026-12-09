import "server-only";

import { Prisma } from "@prisma/client";
import type { Actor } from "@/lib/auth/session";
import { assertStoreAccess } from "@/lib/auth/session";
import { prisma } from "@/lib/db";

const PAGE_SIZE = 25;
const STATUSES = new Set(["ACTIVE", "INACTIVE", "ARCHIVED"]);

function assertCustomerView(actor: Actor) {
  if (!actor.isAdministrator && !actor.permissions.has("customers.view")) throw new Error("You do not have permission to view customers.");
}

function customerStoreClause(actor: Actor, selectedStoreId: string | null): Prisma.CustomerWhereInput | null {
  if (selectedStoreId) {
    assertStoreAccess(actor, selectedStoreId);
    return { OR: [{ homeStoreId: selectedStoreId }, { orders: { some: { storeId: selectedStoreId } } }] };
  }
  if (actor.isAdministrator) return null;
  if (!actor.assignedStoreIds.length) return { id: { in: [] } };
  return { OR: [
    { homeStoreId: { in: actor.assignedStoreIds } },
    { orders: { some: { storeId: { in: actor.assignedStoreIds } } } },
  ] };
}

function accessibleOrderWhere(actor: Actor, selectedStoreId: string | null) {
  if (selectedStoreId) {
    assertStoreAccess(actor, selectedStoreId);
    return { storeId: selectedStoreId };
  }
  return actor.isAdministrator ? {} : { storeId: { in: actor.assignedStoreIds } };
}

export async function getCustomers(actor: Actor, selectedStoreId: string | null, options: { query?: string; status?: string; page?: number }) {
  assertCustomerView(actor);
  const query = options.query?.trim().slice(0, 120) ?? "";
  const requestedStatus = options.status ?? "ALL";
  const status = STATUSES.has(requestedStatus) ? requestedStatus as "ACTIVE" | "INACTIVE" | "ARCHIVED" : "ALL";
  const page = Number.isSafeInteger(options.page) && (options.page ?? 0) > 0 ? options.page as number : 1;
  const clauses: Prisma.CustomerWhereInput[] = [];
  const storeClause = customerStoreClause(actor, selectedStoreId);
  if (storeClause) clauses.push(storeClause);
  if (status !== "ALL") clauses.push({ status });
  if (query) clauses.push({ OR: [
    { name: { contains: query } },
    { phone: { contains: query } },
    { normalizedPhone: { contains: query } },
    { alternatePhone: { contains: query } },
    { normalizedAltPhone: { contains: query } },
  ] });
  const where: Prisma.CustomerWhereInput = clauses.length ? { AND: clauses } : {};
  const orderWhere = accessibleOrderWhere(actor, selectedStoreId);
  const [count, rows] = await prisma.$transaction([
    prisma.customer.count({ where }),
    prisma.customer.findMany({
      where,
      orderBy: [{ status: "asc" }, { updatedAt: "desc" }],
      skip: (page - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
      select: {
        id: true, name: true, phone: true, alternatePhone: true, status: true, homeStore: { select: { name: true } }, updatedAt: true,
        _count: { select: { orders: { where: orderWhere } } },
      },
    }),
  ]);
  return { rows, count, page, pageCount: Math.max(1, Math.ceil(count / PAGE_SIZE)), pageSize: PAGE_SIZE, status, query };
}

export async function getCustomer(actor: Actor, customerId: string, selectedStoreId: string | null) {
  if (!actor.isAdministrator && !["customers.view", "customers.edit", "customers.archive", "customers.restore"].some((permission) => actor.permissions.has(permission))) {
    throw new Error("You do not have permission to view customers.");
  }
  const clauses: Prisma.CustomerWhereInput[] = [{ id: customerId }];
  const storeClause = customerStoreClause(actor, selectedStoreId);
  if (storeClause) clauses.push(storeClause);
  const orderWhere = accessibleOrderWhere(actor, selectedStoreId);
  const customer = await prisma.customer.findFirst({
    where: { AND: clauses },
    include: {
      homeStore: { select: { id: true, name: true } },
      addresses: { orderBy: [{ isDefault: "desc" }, { createdAt: "desc" }] },
      orders: {
        where: orderWhere,
        orderBy: { orderAt: "desc" },
        take: 10,
        select: { id: true, number: true, orderAt: true, status: true, store: { select: { name: true } } },
      },
      _count: { select: { orders: { where: orderWhere } } },
    },
  });
  if (!customer) return null;
  const canViewOrders = actor.isAdministrator || actor.permissions.has("orders.view");
  return {
    ...customer,
    orders: canViewOrders ? customer.orders : [],
    _count: { ...customer._count, orders: canViewOrders ? customer._count.orders : 0 },
  };
}

export async function getCustomerFormStores(actor: Actor) {
  if (!actor.isAdministrator && !actor.permissions.has("customers.create")) throw new Error("You do not have permission to create customers.");
  return prisma.store.findMany({
    where: actor.isAdministrator ? { status: "ACTIVE" } : { id: { in: actor.assignedStoreIds }, status: "ACTIVE" },
    select: { id: true, code: true, name: true },
    orderBy: { name: "asc" },
  });
}
