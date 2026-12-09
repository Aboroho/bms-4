import "server-only";

import type { Actor } from "@/lib/auth/session";
import { prisma } from "@/lib/db";

const PAGE_SIZE = 25;
const STATUSES = new Set(["ACTIVE", "INACTIVE", "ARCHIVED"]);

function assertSupplierAccess(actor: Actor) {
  if (!actor.isAdministrator && !actor.permissions.has("suppliers.view") && !actor.permissions.has("suppliers.manage")) throw new Error("You do not have permission to view suppliers.");
}

export async function getSuppliers(actor: Actor, options: { query?: string; status?: string; page?: number }) {
  assertSupplierAccess(actor);
  const query = options.query?.trim().slice(0, 120) ?? "";
  const requestedStatus = options.status ?? "ALL";
  const status = STATUSES.has(requestedStatus) ? requestedStatus as "ACTIVE" | "INACTIVE" | "ARCHIVED" : "ALL";
  const page = Number.isSafeInteger(options.page) && (options.page ?? 0) > 0 ? options.page as number : 1;
  const where = {
    ...(status === "ALL" ? {} : { status }),
    ...(query ? { OR: [
      { name: { contains: query } },
      { contactPerson: { contains: query } },
      { phone: { contains: query } },
      { email: { contains: query } },
    ] } : {}),
  };
  const [count, rows] = await prisma.$transaction([
    prisma.supplier.count({ where }),
    prisma.supplier.findMany({
      where,
      orderBy: [{ status: "asc" }, { name: "asc" }],
      skip: (page - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
      select: {
        id: true, name: true, contactPerson: true, phone: true, email: true, status: true,
        _count: { select: { purchases: true } },
      },
    }),
  ]);
  return { rows, count, page, pageCount: Math.max(1, Math.ceil(count / PAGE_SIZE)), pageSize: PAGE_SIZE, status, query };
}

export async function getSupplier(actor: Actor, supplierId: string) {
  assertSupplierAccess(actor);
  return prisma.supplier.findUnique({
    where: { id: supplierId },
    include: { _count: { select: { purchases: true } } },
  });
}
