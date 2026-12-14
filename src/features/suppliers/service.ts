import 'server-only';

import { prisma } from '@/lib/db';
import { withTransaction } from '@/lib/db-utils';
import { DomainError, NotFoundError } from '@/lib/errors';
import { nextDocumentNumber } from '@/lib/documents';
import { recordActivity } from '@/lib/activity';
import type { SupplierInput } from '@/features/suppliers/schemas';
import type { SessionUser } from '@/lib/auth/session';

/**
 * Suppliers are a standing directory that purchases point at. Every purchase
 * also stores its own snapshot of the supplier name and contact details, so
 * editing or archiving a supplier never rewrites the history of a purchase
 * (spec 5.6).
 */
export type SupplierRow = {
  id: string;
  code: string;
  name: string;
  contactPerson: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  note: string | null;
  isActive: boolean;
  purchaseCount: number;
};

export async function listSuppliers(params: { q?: string; status?: 'ALL' | 'ACTIVE' | 'ARCHIVED' }): Promise<SupplierRow[]> {
  const q = params.q?.trim();
  const status = params.status ?? 'ALL';
  const rows = await prisma.vendor.findMany({
    where: {
      ...(status === 'ACTIVE' ? { isActive: true } : {}),
      ...(status === 'ARCHIVED' ? { isActive: false } : {}),
      ...(q
        ? {
            OR: [
              { name: { contains: q } },
              { contactPerson: { contains: q } },
              { phone: { contains: q } },
            ],
          }
        : {}),
    },
    orderBy: [{ isActive: 'desc' }, { name: 'asc' }],
    select: {
      id: true,
      code: true,
      name: true,
      contactPerson: true,
      phone: true,
      email: true,
      address: true,
      note: true,
      isActive: true,
      _count: { select: { purchases: true } },
    },
  });
  return rows.map(({ _count, ...row }) => ({ ...row, purchaseCount: _count.purchases }));
}

/** Active suppliers only — what a purchase form is allowed to pick. */
export async function activeSupplierOptions(): Promise<Array<{ id: string; name: string; contactPerson: string | null; phone: string | null }>> {
  return prisma.vendor.findMany({
    where: { isActive: true },
    orderBy: { name: 'asc' },
    select: { id: true, name: true, contactPerson: true, phone: true },
  });
}

export async function getSupplier(id: string) {
  const supplier = await prisma.vendor.findUnique({
    where: { id },
    select: {
      id: true,
      code: true,
      name: true,
      contactPerson: true,
      phone: true,
      email: true,
      address: true,
      note: true,
      isActive: true,
      createdAt: true,
      purchases: {
        orderBy: { createdAt: 'desc' },
        take: 5,
        select: {
          id: true,
          code: true,
          status: true,
          purchaseDate: true,
          lines: { select: { orderedQuantity: true, receivedQuantity: true, lostQuantity: true, unitCost: true } },
        },
      },
      _count: { select: { purchases: true } },
    },
  });
  if (!supplier) throw new NotFoundError('Supplier');
  const { _count, ...rest } = supplier;
  return {
    ...rest,
    // A purchase carries no declared total; its value is what the lines record.
    purchases: rest.purchases.map((purchase) => ({
      ...purchase,
      value: purchase.lines
        .reduce((sum, line) => sum + Number(line.unitCost?.toString() ?? 0) * line.orderedQuantity, 0)
        .toFixed(2),
    })),
    purchaseCount: _count.purchases,
  };
}

async function assertNameAvailable(name: string, exceptId?: string) {
  const clash = await prisma.vendor.findFirst({
    where: { name, ...(exceptId ? { id: { not: exceptId } } : {}) },
    select: { id: true },
  });
  if (clash) throw new DomainError('A supplier with this name already exists.', 'CONFLICT', { fieldErrors: { name: ['That name is already in use'] } });
}

export async function createSupplier(user: SessionUser, input: SupplierInput): Promise<{ id: string; code: string }> {
  await assertNameAvailable(input.name);
  return withTransaction(async (tx) => {
    const code = await nextDocumentNumber(tx, 'SUPPLIER');
    const supplier = await tx.vendor.create({
      data: {
        code,
        name: input.name,
        contactPerson: input.contactPerson,
        phone: input.phone,
        email: input.email,
        address: input.address,
        note: input.note,
        isActive: input.isActive,
        createdById: user.id,
        createdByName: user.name,
      },
      select: { id: true, code: true },
    });
    await recordActivity(tx, user, {
      module: 'suppliers',
      action: 'SUPPLIER_CREATED',
      entityType: 'Supplier',
      entityId: supplier.id,
      entityRef: supplier.code,
      afterData: { name: input.name },
    });
    return supplier;
  });
}

export async function updateSupplier(user: SessionUser, input: SupplierInput & { id: string }): Promise<void> {
  await assertNameAvailable(input.name, input.id);
  await withTransaction(async (tx) => {
    const existing = await tx.vendor.findUnique({ where: { id: input.id }, select: { id: true, name: true } });
    if (!existing) throw new NotFoundError('Supplier');
    await tx.vendor.update({
      where: { id: input.id },
      data: {
        name: input.name,
        contactPerson: input.contactPerson,
        phone: input.phone,
        email: input.email,
        address: input.address,
        note: input.note,
        isActive: input.isActive,
      },
    });
    await recordActivity(tx, user, {
      module: 'suppliers',
      action: 'SUPPLIER_UPDATED',
      entityType: 'Supplier',
      entityId: input.id,
      entityRef: existing.name,
      beforeData: { name: existing.name },
      afterData: { name: input.name },
    });
  });
}

export async function setSupplierActive(user: SessionUser, input: { id: string; isActive: boolean }): Promise<void> {
  await withTransaction(async (tx) => {
    const existing = await tx.vendor.findUnique({ where: { id: input.id }, select: { id: true, name: true } });
    if (!existing) throw new NotFoundError('Supplier');
    await tx.vendor.update({ where: { id: input.id }, data: { isActive: input.isActive } });
    await recordActivity(tx, user, {
      module: 'suppliers',
      action: input.isActive ? 'SUPPLIER_RESTORED' : 'SUPPLIER_ARCHIVED',
      entityType: 'Supplier',
      entityId: input.id,
      entityRef: existing.name,
    });
  });
}

/**
 * A supplier with purchase history can only be archived: deleting it would orphan
 * the purchases that point at it. Suppliers with no history may be removed.
 */
export async function deleteSupplier(user: SessionUser, input: { id: string }): Promise<void> {
  await withTransaction(async (tx) => {
    const existing = await tx.vendor.findUnique({
      where: { id: input.id },
      select: { id: true, name: true, _count: { select: { purchases: true } } },
    });
    if (!existing) throw new NotFoundError('Supplier');
    if (existing._count.purchases > 0) {
      throw new DomainError('This supplier has purchase history. Archive it instead.', 'CONFLICT');
    }
    await tx.vendor.delete({ where: { id: input.id } });
    await recordActivity(tx, user, {
      module: 'suppliers',
      action: 'SUPPLIER_DELETED',
      entityType: 'Supplier',
      entityId: input.id,
      entityRef: existing.name,
    });
  });
}
